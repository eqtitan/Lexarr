import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { getMediaState } from "@/lib/arr/media-state";
import type { Prisma } from "@prisma/client";
import { getDailyRetryEnabled } from "@/lib/settings";
import { maybeDailyRetry } from "./daily-retry";
import { SENT_TO_ARR, inUsedApps, LEGACY_NO_SOURCES, bookStallReason, markAvailable, unreleasedMessage } from "./shared";

// ── Late-arrival sweep ──────────────────────────────────────────────────
// Lexarr gives up on a request (stalled at 12h, failed at ~60h) long before
// the *arr does: Radarr/Sonarr/Lidarr keep the title monitored and grab it
// whenever a release shows up. Before this sweep "failed" was terminal and
// never re-checked, so titles that downloaded days later still showed as
// failed (found live 2026-11-13: 21 of 51 failed requests were on disk).

/** Re-check a given failed/stalled request at most this often. */
export const LATE_ARRIVAL_RECHECK_MS = 6 * 60 * 60 * 1000;
/** Stop looking this long after the request failed. */
export const LATE_ARRIVAL_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;
/** Tell the requester only if it failed this recently; older ones flip quietly. */
export const LATE_ARRIVAL_NOTIFY_MS = 30 * 24 * 60 * 60 * 1000;
/** Failures that can't fix themselves: the *arr tracks something else, or the
 *  item is gone. Re-checking those would be wrong (drift) or pointless (404). */
const UNRECOVERABLE_PREFIXES = ["Tracker drift", "Deleted from *arr"];

/** requestId → when the sweep last checked it. In memory on purpose: a
 *  write to the row would bump updatedAt, which Tier C reads as "stalled
 *  since". A restart just means each row is re-checked once early.
 *  Kept on globalThis so the admin dashboard's route, which Next.js bundles
 *  apart from instrumentation.ts (where the poller runs), reads the same map. */
const CHECKED_KEY = Symbol.for("lexarr.lateArrivalCheckedAt");
const holder = globalThis as unknown as Record<symbol, Map<string, number> | undefined>;
const lateArrivalCheckedAt: Map<string, number> = (holder[CHECKED_KEY] ??= new Map<string, number>());

/** When the late-arrival sweep last looked at this request in this process,
 *  or null if it hasn't since the server started. */
export function lateArrivalLastChecked(requestId: string): Date | null {
  const at = lateArrivalCheckedAt.get(requestId);
  return at === undefined ? null : new Date(at);
}

/** Will the sweep keep looking at this failed/stalled request? Mirrors the
 *  sweep's own filter (sent to an app this install uses, inside the window,
 *  not an unrecoverable failure). */
export function lateArrivalWatched(
  req: { mediaType: string; arrId: number | null; externalId2: string | null; lastError: string | null; updatedAt: Date },
  usedMediaTypes: readonly string[],
  now: Date,
): boolean {
  const sent = req.arrId != null || (req.mediaType === "book" && req.externalId2 != null && req.externalId2 !== "0");
  return sent && usedMediaTypes.includes(req.mediaType) && lateArrivalEligible(req, now);
}

/** Test hook: forget when rows were last swept. */
export function _resetLateArrivalCache(): void {
  lateArrivalCheckedAt.clear();
}

export async function sweepLateArrivals(now: Date): Promise<number> {
  const candidates = await prisma.request.findMany({
    where: {
      status: { in: ["failed", "stalled"] },
      ...SENT_TO_ARR,
      ...inUsedApps(),
      updatedAt: { gt: new Date(now.getTime() - LATE_ARRIVAL_WINDOW_MS) },
    },
  });

  let recovered = 0;
  // Read once per sweep. A settings read that fails leaves it on.
  const dailyRetry = candidates.length > 0 ? await getDailyRetryEnabled().catch(() => true) : false;
  for (const req of candidates) {
    if (!lateArrivalEligible(req, now)) continue;
    const last = lateArrivalCheckedAt.get(req.id);
    if (last !== undefined && now.getTime() - last < LATE_ARRIVAL_RECHECK_MS) continue;
    lateArrivalCheckedAt.set(req.id, now.getTime());

    try {
      if (await checkLateArrival(req, now)) {
        recovered++;
        continue;
      }
    } catch (err) {
      // A 404 / network error just means "not this time" -- the row stays
      // failed exactly as it was. Debug only: this runs for every candidate.
      log.debug("status-checker: late-arrival check failed", { requestId: req.id, err });
      continue;
    }
    // Still failed after the check (not on disk, not downloading, out
    // already): ask its app to search again, at most once a day.
    if (dailyRetry && req.status === "failed") {
      try {
        await maybeDailyRetry(req.id, now);
      } catch (err) {
        log.debug("status-checker: daily retry step failed", { requestId: req.id, err });
      }
    }
  }
  return recovered;
}

/** May the late-arrival logic touch this failed/stalled row? Not when the
 *  failure can't fix itself, and not long after Lexarr gave up. */
export function lateArrivalEligible(req: { lastError: string | null; updatedAt: Date }, now: Date): boolean {
  if (req.lastError && UNRECOVERABLE_PREFIXES.some((p) => req.lastError!.startsWith(p))) return false;
  return now.getTime() - req.updatedAt.getTime() < LATE_ARRIVAL_WINDOW_MS;
}

/** Tier B's reason for a title that got part of the way ("— partial at 56%"). */
const PARTIAL_AT = /— partial at (\d+)%$/;

/**
 * Look at one failed or stalled request again and move it on if its *arr
 * has: on disk → available; not out yet → approved; downloading again →
 * downloading. Returns true only for a move to available. Shared by the
 * sweep (each row at most every 6h) and the import webhooks (right away),
 * so a title imported after Lexarr gave up shows as available within
 * seconds instead of hours (found live).
 * Throws on an *arr error; callers treat that as "not this time".
 */
export async function checkLateArrival(req: Prisma.RequestGetPayload<object>, now: Date): Promise<boolean> {
  // Books always report LazyLibrarian's "Snatched" as in-queue; asking for
  // their queue would also count every Wanted book as downloading.
  const state = await getMediaState(req, { checkIdentity: true, checkQueue: req.mediaType !== "book", now });
  if (state.identityMismatch) return false;

  // A stalled or failed title that turns out not to be out yet (a show
  // that hasn't premiered, a movie still in theaters) isn't stuck: park
  // it back at "approved" with the reason, where the main loop keeps
  // watching it and the *arr grabs it on release day. The main loop
  // never looks at stalled/failed rows, so without this a stalled one
  // would be failed by Tier C after 48h, and a failed one (given up on
  // before in-theaters counted as unreleased) would stay failed.
  if (!state.available && state.unreleased) {
    const moved = await updateRequestIfStatus(req.id, req.status, {
      status: "approved",
      lastError: unreleasedMessage(state.unreleased),
      lastCheckedAt: now,
    });
    if (moved) {
      await prisma.pipelineEvent.create({
        data: {
          requestId: req.id,
          event: "approved",
          detail: JSON.stringify({ reason: `unreleased_from_${req.status}`, releaseDate: state.unreleased.releaseDate }),
        },
      });
      lateArrivalCheckedAt.delete(req.id);
    }
    return false;
  }
  // A stalled or failed title its *arr is downloading again (a later
  // search found a copy) is back in progress. Books had this first; for
  // movies, shows and music the request stayed "failed" until the file
  // landed. Back at "downloading" the main loop
  // and the stall tiers watch it again.
  if (!state.available && state.inQueue) {
    const moved = await updateRequestIfStatus(req.id, req.status, {
      status: "downloading",
      lastError: null,
      lastCheckedAt: now,
    });
    if (moved) {
      await prisma.pipelineEvent.create({
        data: {
          requestId: req.id,
          event: "downloading",
          detail: JSON.stringify({ reason: `resnatched_from_${req.status}` }),
        },
      });
      lateArrivalCheckedAt.delete(req.id);
    }
    return false;
  }
  // Books stalled before 0.28.3 still carry the generic "indexers
  // returned nothing", usually wrong (LazyLibrarian had tried and lost
  // several downloads). Rewrite it once with the real reason. updatedAt
  // is kept so the 48h stalled → failed clock doesn't restart.
  if (
    !state.available &&
    req.mediaType === "book" &&
    req.status === "stalled" &&
    req.lastError?.endsWith(LEGACY_NO_SOURCES)
  ) {
    const ageMs = now.getTime() - new Date(req.approvedAt ?? req.createdAt).getTime();
    await updateRequestIfStatus(req.id, "stalled", {
      lastError: await bookStallReason(req, ageMs),
      updatedAt: req.updatedAt,
    });
    return false;
  }
  // A show that kept filling in after Lexarr gave up: keep "partial at N%"
  // true (a show read 5% at 56%). Message only -- updatedAt is kept, so
  // neither the 48h clock nor the 120-day window moves.
  const partial = req.lastError?.match(PARTIAL_AT);
  if (!state.available && partial && state.percent > 0) {
    const pct = state.percent.toFixed(0);
    if (pct !== partial[1]) {
      await updateRequestIfStatus(req.id, req.status, {
        lastError: req.lastError!.replace(PARTIAL_AT, `— partial at ${pct}%`),
        updatedAt: req.updatedAt,
      });
    }
    return false;
  }
  if (!state.available) return false;

  // When did Lexarr give up? The newest "failed" event, else the row's
  // last write (a failed row is otherwise left untouched).
  const failedEvent = await prisma.pipelineEvent.findFirst({
    where: { requestId: req.id, event: "failed" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const gaveUpAt = failedEvent?.createdAt ?? req.updatedAt;
  const notifyOwner = now.getTime() - gaveUpAt.getTime() <= LATE_ARRIVAL_NOTIFY_MS;

  const moved = await markAvailable(req, req.status, now, {
    notifyOwner,
    detail: {
      reason: "late_arrival",
      from: req.status,
      gaveUpAt: gaveUpAt.toISOString(),
      previousError: req.lastError?.slice(0, 200) ?? null,
      notified: notifyOwner,
    },
  });
  if (moved) {
    lateArrivalCheckedAt.delete(req.id);
    log.info("status-checker: late arrival recovered", {
      requestId: req.id,
      title: req.title,
      from: req.status,
      notified: notifyOwner,
    });
  }
  return moved;
}

/**
 * Webhook for a title Lexarr had already given up on (failed or stalled):
 * run the late-arrival check now instead of waiting up to 6h for the
 * sweep. Tracker drift / deleted rows and ones outside the 120-day window
 * stay as they are, exactly as in the sweep.
 */
export async function checkSingleLateArrival(
  mediaType: string,
  arrId: number,
  scope: Prisma.RequestWhereInput,
): Promise<boolean> {
  const now = new Date();
  const request = await prisma.request.findFirst({
    where: { ...scope, mediaType, arrId, status: { in: ["failed", "stalled"] } },
    orderBy: { updatedAt: "desc" },
  });
  if (!request || !lateArrivalEligible(request, now)) return false;
  try {
    return await checkLateArrival(request, now);
  } catch (err) {
    log.warn("status-checker: webhook-triggered late-arrival check failed", { err });
    return false;
  }
}
