/**
 * Daily retry of released titles that failed.
 *
 * Radarr, Sonarr and Lidarr keep a monitored title on their wanted list
 * and grab it when a release turns up in their RSS feeds. Their feeds
 * only show new uploads, though, so a copy that appeared while nobody
 * was looking can sit unnoticed. Once a day, for at most DAILY_RETRY_MAX
 * days, ask the title's app to run its own search for it again.
 *
 * - Only failed titles that are out: an unreleased title is waiting, not
 *   failed (the late-arrival check parks those at "approved" first).
 * - Never for failures that can't fix themselves (tracker drift, deleted).
 * - Its own count (dailyRetryCount), apart from the admin's manual
 *   retries (retryCount) and Tier A's resends (autoRetryCount).
 * - Quiet: no notification per attempt. The requester hears when it
 *   arrives (late-arrival sweep) as before.
 * - Keeps updatedAt, so neither the 120-day late-arrival window nor
 *   any "stalled since" clock moves.
 * - An admin switch (Admin → Settings) turns it off.
 */
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { DAILY_RETRY_MAX, isUnreleased } from "@/lib/pipeline-rules";
import type { Prisma } from "@prisma/client";
import { askArrToSearch, notMonitoredMessage } from "./arr-search";

export { DAILY_RETRY_MAX };
/** Space between two daily retries. A little under a day, so a sweep
 *  that runs a few minutes early doesn't skip a whole day. */
export const DAILY_RETRY_SPACING_MS = 23 * 60 * 60 * 1000;

const UNRECOVERABLE_PREFIXES = ["Tracker drift", "Deleted from *arr"];

type Row = Prisma.RequestGetPayload<object>;

/** Is this failed row due a daily retry now? */
export function dailyRetryDue(
  req: Pick<Row, "status" | "lastError" | "dailyRetryCount" | "lastDailyRetryAt">,
  now: Date,
): boolean {
  if (req.status !== "failed") return false;
  if (isUnreleased(req.lastError)) return false;
  if (req.lastError && UNRECOVERABLE_PREFIXES.some((p) => req.lastError!.startsWith(p))) return false;
  if (req.dailyRetryCount >= DAILY_RETRY_MAX) return false;
  if (req.lastDailyRetryAt && now.getTime() - req.lastDailyRetryAt.getTime() < DAILY_RETRY_SPACING_MS) return false;
  return true;
}

/**
 * Retry one request if it's due. Reads the row again first, because the
 * late-arrival check just before may have moved it. Returns true when the
 * app was asked to search.
 */
export async function maybeDailyRetry(requestId: string, now: Date): Promise<boolean> {
  const req = await prisma.request.findUnique({ where: { id: requestId } });
  if (!req || !dailyRetryDue(req, now)) return false;

  let outcome;
  try {
    outcome = await askArrToSearch(req);
  } catch (err: unknown) {
    // App down or the item gone: try again next day, without spending a try.
    log.debug("status-checker: daily retry failed", { requestId, err });
    return false;
  }

  if (outcome === "not_sent") return false;

  if (outcome === "not_monitored") {
    // Someone unmonitored it in the app. Say so once and stop asking.
    await updateRequestIfStatus(req.id, "failed", {
      lastError: notMonitoredMessage(req.mediaType),
      lastDailyRetryAt: now,
      dailyRetryCount: DAILY_RETRY_MAX,
      updatedAt: req.updatedAt,
    });
    await prisma.pipelineEvent.create({
      data: { requestId: req.id, event: "daily_retry", detail: JSON.stringify({ outcome: "not_monitored" }) },
    });
    return false;
  }

  const attempt = req.dailyRetryCount + 1;
  const written = await updateRequestIfStatus(req.id, "failed", {
    dailyRetryCount: attempt,
    lastDailyRetryAt: now,
    updatedAt: req.updatedAt,
  });
  if (!written) return false;
  await prisma.pipelineEvent.create({
    data: {
      requestId: req.id,
      event: "daily_retry",
      detail: JSON.stringify({ outcome: "searched", attempt, of: DAILY_RETRY_MAX }),
    },
  });
  return true;
}
