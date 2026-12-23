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
 * - Paced: at most DAILY_RETRY_PER_CYCLE searches per status cycle (one a
 *   minute), longest-waiting first, so a server with a backlog of failed
 *   titles (first start after upgrading, every row due at once) asks its
 *   apps a couple of times a minute rather than all at once.
 * - Only titles that failed in the last DAILY_RETRY_MAX_AGE_MS: older
 *   ones stay with the late-arrival sweep, which still notices if they
 *   turn up.
 * - Only rows the late-arrival check has looked at since this server
 *   started, so a title that turned out to be unreleased or already
 *   downloading has been moved on first.
 */
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { DAILY_RETRY_MAX, isUnreleased } from "@/lib/pipeline-rules";
import type { Prisma } from "@prisma/client";
import { getDailyRetryEnabled } from "@/lib/settings";
import { lateArrivalLastChecked } from "./late-arrivals";
import { SENT_TO_ARR, inUsedApps } from "./shared";
import { askArrToSearch, notMonitoredMessage } from "./arr-search";

export { DAILY_RETRY_MAX };
/** Space between two daily retries. A little under a day, so a sweep
 *  that runs a few minutes early doesn't skip a whole day. */
export const DAILY_RETRY_SPACING_MS = 23 * 60 * 60 * 1000;

/** Most searches the daily retry asks for in one status cycle (one a minute). */
export const DAILY_RETRY_PER_CYCLE = 2;
/** Only titles that failed this recently (updatedAt is kept by the retry). */
export const DAILY_RETRY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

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

/**
 * One status cycle's daily retries: the failed titles that are due,
 * longest-waiting first, at most DAILY_RETRY_PER_CYCLE. Returns how many
 * searches it asked for.
 */
export async function runDailyRetries(now: Date): Promise<number> {
  if (!(await getDailyRetryEnabled().catch(() => true))) return 0;
  const due = await prisma.request.findMany({
    where: {
      status: "failed",
      ...inUsedApps(),
      dailyRetryCount: { lt: DAILY_RETRY_MAX },
      updatedAt: { gt: new Date(now.getTime() - DAILY_RETRY_MAX_AGE_MS) },
      AND: [
        SENT_TO_ARR,
        { OR: [{ lastDailyRetryAt: null }, { lastDailyRetryAt: { lt: new Date(now.getTime() - DAILY_RETRY_SPACING_MS) } }] },
      ],
    },
    // Never tried first (nulls sort first ascending in SQLite), then the
    // one tried longest ago; among never-tried, the newest failure first.
    orderBy: [{ lastDailyRetryAt: "asc" }, { updatedAt: "desc" }],
    take: 50,
    select: { id: true },
  });
  let asked = 0;
  for (const { id } of due) {
    if (asked >= DAILY_RETRY_PER_CYCLE) break;
    if (!lateArrivalLastChecked(id)) continue;
    try {
      if (await maybeDailyRetry(id, now)) asked++;
    } catch (err) {
      log.debug("status-checker: daily retry step failed", { requestId: id, err });
    }
  }
  return asked;
}
