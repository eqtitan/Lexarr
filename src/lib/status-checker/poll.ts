import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { getMediaState } from "@/lib/arr/media-state";
import { isUnreleased } from "@/lib/pipeline-rules";
import { userFacingError } from "@/lib/user-facing-error";
import { askArrToSearch } from "./arr-search";
import { SENT_TO_ARR, inUsedApps, markAvailable, unreleasedMessage } from "./shared";

/** Most release-day searches one cycle asks for. */
export const RELEASE_HANDOFFS_PER_CYCLE = 3;

/**
 * Step 1 of a cycle: look at every approved or downloading request that
 * reached its *arr and move it on (available, downloading, back to
 * approved while unreleased, failed on tracker drift or a 404). Returns
 * how many requests changed status.
 */
export async function pollActiveRequests(now: Date): Promise<number> {
  const activeRequests = await prisma.request.findMany({
    where: {
      status: { in: ["approved", "downloading"] },
      ...SENT_TO_ARR,
      ...inUsedApps(),
    },
  });

  let updated = 0;
  let handoffs = 0;

  for (const req of activeRequests) {
    try {
      const state = await getMediaState(req, {
        checkQueue: req.status === "approved",
        checkIdentity: true,
        now,
      });
      const { available: isAvailable, inQueue, identityMismatch } = state;

      // Unreleased movie (release date still in the future, or announced
      // with no date yet): not expected to download, so park it back at
      // "approved" with the reason instead of leaving it "downloading".
      // Also re-enters here for an already-approved row still carrying one
      // of these messages, so a date that gets announced (or changes)
      // after the initial park isn't frozen on the original wording --
      // this is a message refresh only, not a status change, in that case.
      // Same for an approved row with no message that isn't downloading:
      // Radarr calls a film released 90 days after cinemas when it knows no
      // home date, so a date announced after that puts it back to waiting.
      const idle = req.status === "approved" && !req.lastError && !inQueue && !isAvailable;
      if (!identityMismatch && state.unreleased && (req.status === "downloading" || isUnreleased(req.lastError) || idle)) {
        const { releaseDate, inTheaters } = state.unreleased;
        const newError = unreleasedMessage(state.unreleased);
        if (req.status === "approved" && req.lastError === newError) {
          // Nothing changed -- just prove the check ran.
          await updateRequestIfStatus(req.id, req.status, { lastCheckedAt: now });
          continue;
        }
        const moved = await updateRequestIfStatus(req.id, req.status, {
          status: "approved",
          lastError: newError,
          lastCheckedAt: now,
        });
        if (moved && req.status === "downloading") {
          await prisma.pipelineEvent.create({
            data: {
              requestId: req.id,
              event: "approved",
              detail: JSON.stringify(
                releaseDate
                  ? { reason: "unreleased", releaseDate }
                  : inTheaters
                    ? { reason: "in_theaters" }
                    : { reason: "announced_no_date" },
              ),
            },
          });
          updated++;
        }
        continue;
      }

      if (identityMismatch) {
        const moved = await updateRequestIfStatus(req.id, req.status, {
          status: "failed",
          lastError: `Tracker drift — please re-request. ${identityMismatch}`,
          lastCheckedAt: now,
        });
        if (moved) {
          await prisma.pipelineEvent.create({
            data: {
              requestId: req.id,
              event: "failed",
              detail: JSON.stringify({ reason: "arrid_drift", note: identityMismatch }),
            },
          });
          updated++;
        }
        continue;
      }

      if (isAvailable) {
        if (await markAvailable(req, req.status, now)) updated++;
      } else if (req.status === "approved" && inQueue) {
        const moved = await updateRequestIfStatus(req.id, "approved", {
          status: "downloading",
          lastCheckedAt: now,
          lastError: null,
          checkFailingSince: null,
        });
        if (moved) {
          await prisma.pipelineEvent.create({
            data: { requestId: req.id, event: "downloading" },
          });
          updated++;
        }
      } else {
        // A successful check (even one that changes nothing) proves the
        // *arr is reachable and this request's record is fine -- clear
        // any in-progress "check-failing" streak from a prior blip. Also
        // clear a stale "unreleased" message: state.unreleased is falsy
        // here (the block above already handles the still-unreleased
        // case), so if lastError is still one of those markers the title
        // has since released but nothing's grabbed it yet -- clearing it
        // lets the normal "Not in queue" warning / Tier B apply instead of
        // leaving it silently suppressed forever.
        // Paced: past RELEASE_HANDOFFS_PER_CYCLE, leave the waiting
        // message for the next cycle (a minute later) to hand on.
        const justReleased = isUnreleased(req.lastError) && handoffs < RELEASE_HANDOFFS_PER_CYCLE;
        if (justReleased) handoffs++;
        const cleared = await updateRequestIfStatus(req.id, req.status, {
          lastCheckedAt: now,
          checkFailingSince: req.checkFailingSince ? null : undefined,
          lastError: justReleased ? null : undefined,
          // Start a fresh week of daily retries (daily-retry.ts), the first
          // one a day from now, in case nothing is up yet on the day itself.
          ...(justReleased ? { dailyRetryCount: 0, lastDailyRetryAt: now } : {}),
        });
        // Release day: it was waiting and now it's out. Hand it to its app
        // once, so it searches now rather than whenever a copy shows up in
        // its feed. Clearing the waiting message above is what makes this
        // happen only once.
        if (cleared && justReleased) await releaseHandoff(req);
      }
    } catch (err: unknown) {
      // Do NOT swallow. Surface the error so admins can see why an item is stuck,
      // and always bump lastCheckedAt so Tier B stale-detection can see this row.
      const msg = err instanceof Error ? err.message : String(err);
      const isDeleted = /\b404\b/.test(msg);
      try {
        if (isDeleted) {
          // Item was deleted from the *arr — no point retrying. Flip to failed now.
          const moved = await updateRequestIfStatus(req.id, req.status, {
            status: "failed",
            lastCheckedAt: now,
            lastError: `Deleted from *arr — please re-request`,
            checkFailingSince: null,
          });
          if (moved) {
            await prisma.pipelineEvent.create({
              data: {
                requestId: req.id,
                event: "failed",
                detail: JSON.stringify({ reason: "arr_404", raw: msg.slice(0, 200) }),
              },
            });
          }
        } else {
          // Stamp checkFailingSince on the FIRST failure only -- lastError
          // gets overwritten every cycle, which previously made it
          // impossible to tell a 5-minute blip from a 2-month-old one (see
          // the new escalation tier below, which reads this field).
          await updateRequestIfStatus(req.id, req.status, {
            lastCheckedAt: now,
            lastError: userFacingError(`Check failed: ${msg}`),
            checkFailingSince: req.checkFailingSince ?? now,
          });
        }
      } catch (err) {
        log.error("status-checker: could not record a failed check", { err });
        // If even the DB write fails there's nothing meaningful we can do here.
      }
    }
  }
  return updated;
}

/** One search request to the title's app on release day. Never throws:
 *  the app also picks the release up from its own feed. */
async function releaseHandoff(req: Parameters<typeof askArrToSearch>[0] & { id: string }): Promise<void> {
  try {
    const outcome = await askArrToSearch(req);
    await prisma.pipelineEvent.create({
      data: { requestId: req.id, event: "release_handoff", detail: JSON.stringify({ outcome }) },
    });
  } catch (err: unknown) {
    log.warn("status-checker: release-day search request failed", { requestId: req.id, err });
  }
}
