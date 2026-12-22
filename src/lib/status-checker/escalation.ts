import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { notify } from "@/lib/notifications";
import { sendToArrAndUpdateStatus } from "@/lib/services/request";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { getMediaState } from "@/lib/arr/media-state";
import { PIPELINE_RULES } from "@/lib/pipeline-rules";
import { userFacingError } from "@/lib/user-facing-error";
import type { MediaType, MusicReleaseType, BookFormat } from "@/types";
import { SENT_TO_ARR, MAX_AUTO_RETRIES, ageLabel, LEGACY_NO_SOURCES, bookStallReason } from "./shared";

// Steps 2-5 of a cycle: the escalation tiers that move a request on when
// it has been stuck too long. index.ts runs them in this order: B, A, C, D.

/** Tier B: downloading for 12h+ with nothing in the *arr queue → stalled. */
export async function flagStalledDownloads(now: Date): Promise<void> {
  // ────────────────────────────────────────────────────────────────────
  // Tier B — "No releases found" stall detection (NEW)
  // Covers monitored items that have never downloaded anything and are
  // not in the *arr queue. Books are now included. Uses a 12h floor so
  // we don't race the *arr's initial search cycle.
  //
  // Measured from approvedAt (when the request actually reached the
  // *arr), not createdAt (when the user first submitted it) -- a request
  // that sat "pending" for a day before approval would otherwise be
  // eligible for this tier within seconds of being sent, flagged
  // "stalled" with a misleading "No releases found after 1d" before the
  // *arr had even started searching. Same approvedAt-with-createdAt-
  // fallback pattern Tier A already uses below.
  // ────────────────────────────────────────────────────────────────────
  const noSourcesCutoff = new Date(
    now.getTime() - PIPELINE_RULES["no-sources-found"].escalateThresholdMs,
  );
  // Age-based filter: any download older than 12h gets re-evaluated regardless of
  // when we last looked. Internal checks return early if the item is in queue /
  // has hasFile, so running this every cycle for old items is cheap.
  const neverFoundCandidates = await prisma.request.findMany({
    where: {
      status: "downloading",
      AND: [
        SENT_TO_ARR,
        {
          OR: [
            { approvedAt: { lt: noSourcesCutoff } },
            { approvedAt: null, createdAt: { lt: noSourcesCutoff } },
          ],
        },
      ],
    },
  });

  for (const req of neverFoundCandidates) {
    try {
      // LazyLibrarian's Wanted list means "still searching", not an active
      // download, so books never count as in-queue here: the age-based
      // stall applies to them.
      const state = await getMediaState(req, { checkQueue: req.mediaType !== "book" });
      const hasFile = state.available;
      const inArrQueue = state.inQueue;
      const percent = state.percent;

      if (hasFile) {
        // Becomes available naturally on the next poll cycle.
        continue;
      }
      if (inArrQueue) {
        // Genuinely downloading — stamp lastCheckedAt so we don't loop on it.
        await updateRequestIfStatus(req.id, "downloading", {
          lastCheckedAt: now,
          checkFailingSince: req.checkFailingSince ? null : undefined,
        });
        continue;
      }

      const ageMs = now.getTime() - new Date(req.approvedAt ?? req.createdAt).getTime();
      const reason =
        req.mediaType === "book"
          ? await bookStallReason(req, ageMs)
          : percent > 0
            ? `No additional releases found after ${ageLabel(ageMs)} — partial at ${percent.toFixed(0)}%`
            : `No releases found after ${ageLabel(ageMs)} — ${LEGACY_NO_SOURCES}`;

      const moved = await updateRequestIfStatus(req.id, "downloading", {
        status: "stalled",
        lastError: reason,
        lastCheckedAt: now,
        checkFailingSince: null,
      });
      if (!moved) continue;
      await prisma.pipelineEvent.create({
        data: {
          requestId: req.id,
          event: "stalled",
          detail: JSON.stringify({
            reason: "no_sources_found",
            ageHours: Math.floor(ageMs / 3_600_000),
            percent,
          }),
        },
      });
      // Previously silent on every channel -- this was pipeline-event-only,
      // so neither the admin nor the requester learned a title stalled
      // until someone happened to open the dashboard.
      const stalledUser = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { name: true },
      });
      void notify({
        event: "stalled",
        title: req.title,
        mediaType: req.mediaType as MediaType,
        status: "stalled",
        user: stalledUser?.name || "Unknown",
        detail: reason,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        await updateRequestIfStatus(req.id, "downloading", {
          lastCheckedAt: now,
          lastError: userFacingError(`Stall check failed: ${msg}`),
          checkFailingSince: req.checkFailingSince ?? now,
        });
      } catch (err) {
        log.error("status-checker: could not record a failed stall check", { err });
        // Skip
      }
    }
  }

  // (Removed: a legacy 24h lastCheckedAt-staleness "stuck" marker used to
  // live here. It could only fire when polling itself had been failing
  // for 24h straight -- a case lastError from the per-request catch block
  // above already surfaces -- so it only ever added a confusing duplicate
  // "stalled" PipelineEvent with no status change. Tier B above is the
  // real stall detector now.)
}

/** Tier A: approved but never reached an *arr → send again, then fail.
 *  Returns how many sends succeeded. */
export async function retryUndispatched(now: Date): Promise<number> {
  // ── Auto-escalation Tier A: approved but never reached an *arr → retry ──
  // Up to MAX_AUTO_RETRIES attempts, at most one per hour (each recorded
  // attempt bumps updatedAt). The request stays "approved" between attempts
  // and is only marked failed -- and its owner notified -- after the last
  // one. (Before, the first failed attempt already marked it failed, so the
  // later retries never happened.)
  //
  // Tracked via autoRetryCount, NOT retryCount: retryCount is the admin's
  // manual-retry counter (services/retry.ts), which has no cap. Sharing one
  // counter meant this silent, unattended loop could burn through most of
  // an admin's manual retry budget before they ever saw the request --
  // worse, retry.ts's old hard cap meant the Retry button could disappear
  // from the dashboard with no explanation. Keeping the counters separate
  // means an admin always gets a full, uncapped set of manual attempts
  // regardless of how many background attempts already ran.
  let autoRetried = 0;
  const oneHourAgo = new Date(
    now.getTime() - PIPELINE_RULES["never-dispatched"].escalateThresholdMs,
  );
  const orphanedApproved = await prisma.request.findMany({
    where: {
      status: "approved",
      arrId: null,
      autoRetryCount: { lt: MAX_AUTO_RETRIES },
      updatedAt: { lt: oneHourAgo },
      OR: [
        { approvedAt: { lt: oneHourAgo } },
        { approvedAt: null, createdAt: { lt: oneHourAgo } },
      ],
    },
    include: { user: { select: { name: true } } },
  });

  for (const req of orphanedApproved) {
    const attempt = req.autoRetryCount + 1;
    let arrError: string | undefined;
    try {
      arrError = await sendToArrAndUpdateStatus(req, {
        mediaType: req.mediaType as MediaType,
        externalId: req.externalId,
        artistId: req.externalId2 || undefined,
        title: req.title,
        userName: req.user?.name || "Unknown",
        posterUrl: req.posterPath || undefined,
        releaseType:
          (req.releaseType as MusicReleaseType | null) ||
          undefined,
        bookFormat:
          (req.bookFormat as BookFormat | null) || undefined,
        failOnError: false,
      });
    } catch (err: unknown) {
      arrError = err instanceof Error ? err.message : String(err);
    }

    if (!arrError) {
      autoRetried++;
      await prisma.pipelineEvent.create({
        data: {
          requestId: req.id,
          event: "sent_to_arr",
          detail: JSON.stringify({ autoRetry: true, attempt }),
        },
      });
      continue;
    }

    if (attempt >= MAX_AUTO_RETRIES) {
      const moved = await updateRequestIfStatus(req.id, "approved", {
        status: "failed",
        autoRetryCount: attempt,
        lastError: userFacingError(arrError),
      });
      if (moved) {
        await prisma.pipelineEvent.create({
          data: {
            requestId: req.id,
            event: "failed",
            detail: JSON.stringify({ reason: "max_retries", error: arrError }),
          },
        });
        void notify({
          event: "failed",
          title: req.title,
          mediaType: req.mediaType as MediaType,
          status: "failed",
          user: req.user?.name || "Unknown",
          detail: arrError,
        });
      }
    } else {
      const recorded = await updateRequestIfStatus(req.id, "approved", {
        autoRetryCount: attempt,
        lastError: userFacingError(arrError),
      });
      if (recorded) {
        await prisma.pipelineEvent.create({
          data: {
            requestId: req.id,
            event: "retry_failed",
            detail: JSON.stringify({ attempt, error: arrError }),
          },
        });
      }
    }
  }
  return autoRetried;
}

/** Tier C: stalled for 48h+ → failed. Returns how many failed. */
export async function failLongStalled(now: Date): Promise<number> {
  // ── Auto-escalation Tier C: Stalled + >48 hours → failed ──
  let autoFailed = 0;
  const fortyEightHoursAgo = new Date(
    now.getTime() - PIPELINE_RULES["stalled-too-long"].escalateThresholdMs,
  );
  const stalledTooLong = await prisma.request.findMany({
    where: {
      status: "stalled",
      updatedAt: { lt: fortyEightHoursAgo },
    },
  });

  for (const req of stalledTooLong) {
    const moved = await updateRequestIfStatus(req.id, "stalled", {
      status: "failed",
      lastError: req.lastError || "Auto-failed: no progress after 48 hours",
    });
    if (!moved) continue;
    await prisma.pipelineEvent.create({
      data: {
        requestId: req.id,
        event: "failed",
        detail: JSON.stringify({
          reason: "auto_failed_stalled",
          stalledSince: req.updatedAt?.toISOString(),
        }),
      },
    });
    // Previously silent -- a request could auto-fail after 48h stalled
    // with nobody, admin or requester, ever told.
    const failedUser = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { name: true },
    });
    void notify({
      event: "failed",
      title: req.title,
      mediaType: req.mediaType as MediaType,
      status: "failed",
      user: failedUser?.name || "Unknown",
      detail: req.lastError || "No progress after 48 hours",
    });
    autoFailed++;
  }
  return autoFailed;
}

/** Tier D: its status couldn't be checked for 2h+ → failed. Returns how many failed. */
export async function failUncheckable(now: Date): Promise<number> {
  let autoFailed = 0;
  // ── Auto-escalation Tier D: can't even check it, for >2 hours → failed ──
  // Covers a request that already has an arrId (so Tier A's "never
  // dispatched" rule doesn't see it) and isn't "downloading" (so Tier B's
  // "no sources found" rule doesn't see it either) -- its *arr record is
  // throwing on every poll (network blip, the *arr choking on this one
  // title, etc.). Previously nothing ever escalated this: lastError gets
  // overwritten with the same string every cycle, so the request would
  // just sit at its current status re-accumulating that error forever,
  // with only a passive dashboard badge (if any) to notice it.
  const twoHoursAgo = new Date(
    now.getTime() - PIPELINE_RULES["check-failing"].escalateThresholdMs,
  );
  const checkFailingTooLong = await prisma.request.findMany({
    where: {
      status: { in: ["approved", "downloading"] },
      ...SENT_TO_ARR,
      checkFailingSince: { lt: twoHoursAgo },
    },
    include: { user: { select: { name: true } } },
  });

  for (const req of checkFailingTooLong) {
    const moved = await updateRequestIfStatus(req.id, req.status, {
      status: "failed",
      lastError: req.lastError || "Auto-failed: couldn't verify status for 2+ hours",
    });
    if (!moved) continue;
    await prisma.pipelineEvent.create({
      data: {
        requestId: req.id,
        event: "failed",
        detail: JSON.stringify({
          reason: "check_failing_too_long",
          checkFailingSince: req.checkFailingSince?.toISOString(),
        }),
      },
    });
    void notify({
      event: "failed",
      title: req.title,
      mediaType: req.mediaType as MediaType,
      status: "failed",
      user: req.user?.name || "Unknown",
      detail: req.lastError || "Couldn't verify status for 2+ hours",
    });
    autoFailed++;
  }
  return autoFailed;
}
