/**
 * Shows TheTVDB didn't list yet, looked up again once a day.
 *
 * Sonarr only knows shows TheTVDB lists. A request for a show TheTVDB
 * hasn't added yet (often a brand-new one) fails with NOT_ON_TVDB_MESSAGE
 * and nothing was added to Sonarr, so neither the late-arrival check nor
 * the daily retry (which both need the show in Sonarr) look at it again.
 *
 * - Once a day, for at most TVDB_RELOOKUP_MAX days, ask Sonarr's lookup
 *   whether TheTVDB lists the show now. That's a lookup, not a search:
 *   nothing is added and no indexer is asked.
 * - Listed now: the request is sent to Sonarr as an admin's retry would
 *   be, and goes on as any other request.
 * - Paced like the daily retry: at most TVDB_RELOOKUPS_PER_CYCLE a status
 *   cycle (one a minute), the one looked up longest ago first.
 * - Quiet while it isn't listed: no notification, and updatedAt is kept.
 * - Uses the daily retry's count and its admin switch.
 */
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { notify } from "@/lib/notifications";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { NOT_ON_TVDB_PREFIX, TVDB_RELOOKUP_MAX, isMissingFromTvdb } from "@/lib/pipeline-rules";
import { getDailyRetryEnabled } from "@/lib/settings";
import { isOnTvdb, NOT_ON_TVDB_MESSAGE, NOT_ON_TVDB_GAVE_UP_MESSAGE } from "@/lib/arr/sonarr";
import { sendToArrAndUpdateStatus } from "@/lib/services/request";
import { inUsedApps } from "./shared";
import { DAILY_RETRY_SPACING_MS } from "./daily-retry";

/** Most lookups in one status cycle (one a minute). */
export const TVDB_RELOOKUPS_PER_CYCLE = 1;

type Row = Awaited<ReturnType<typeof prisma.request.findFirstOrThrow>>;

/** Is this row a show that wasn't on TheTVDB, due a lookup now? */
export function tvdbRelookupDue(
  req: Pick<Row, "status" | "mediaType" | "arrId" | "lastError" | "dailyRetryCount" | "lastDailyRetryAt">,
  now: Date,
): boolean {
  if (req.status !== "failed" || req.mediaType !== "tv" || req.arrId !== null) return false;
  if (!isMissingFromTvdb(req.lastError)) return false;
  if (req.dailyRetryCount >= TVDB_RELOOKUP_MAX) return false;
  if (req.lastDailyRetryAt && now.getTime() - req.lastDailyRetryAt.getTime() < DAILY_RETRY_SPACING_MS) return false;
  return true;
}

/** Look one request up. Returns true when it was sent to Sonarr. */
export async function relookupOne(requestId: string, now: Date): Promise<"sent" | "not_listed" | "skipped"> {
  const req = await prisma.request.findUnique({ where: { id: requestId }, include: { user: true } });
  if (!req || !tvdbRelookupDue(req, now)) return "skipped";
  const tmdbId = Number(req.externalId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return "skipped";

  let listed: boolean;
  try {
    listed = await isOnTvdb(tmdbId);
  } catch (err: unknown) {
    // Sonarr or TMDB down: try again next cycle, without spending a day.
    log.debug("status-checker: TheTVDB lookup failed", { requestId, err });
    return "skipped";
  }

  if (!listed) {
    const attempt = req.dailyRetryCount + 1;
    const written = await updateRequestIfStatus(req.id, "failed", {
      dailyRetryCount: attempt,
      lastDailyRetryAt: now,
      lastError: attempt >= TVDB_RELOOKUP_MAX ? NOT_ON_TVDB_GAVE_UP_MESSAGE : NOT_ON_TVDB_MESSAGE,
      updatedAt: req.updatedAt,
    });
    if (written) {
      await prisma.pipelineEvent.create({
        data: {
          requestId: req.id,
          event: "daily_retry",
          detail: JSON.stringify({ outcome: "not_on_tvdb", attempt, of: TVDB_RELOOKUP_MAX }),
        },
      });
    }
    return "not_listed";
  }

  // Listed now: send it as an admin's retry would.
  const reset = await updateRequestIfStatus(req.id, "failed", {
    status: "approved",
    lastError: null,
    dailyRetryCount: req.dailyRetryCount + 1,
    lastDailyRetryAt: now,
  });
  if (!reset) return "skipped";
  await prisma.pipelineEvent.create({
    data: { requestId: req.id, event: "daily_retry", detail: JSON.stringify({ outcome: "on_tvdb_now" }) },
  });
  const arrError = await sendToArrAndUpdateStatus(
    { ...req, status: "approved", lastError: null },
    {
      mediaType: "tv",
      externalId: req.externalId,
      title: req.title,
      userName: req.user?.name || "Unknown",
      posterUrl: req.posterPath || undefined,
    },
  );
  if (arrError) return "skipped";
  void notify({
    event: "retried",
    title: req.title,
    mediaType: "tv",
    status: "approved",
    user: req.user?.name || "Unknown",
    detail: "TheTVDB lists it now, so it was sent to Sonarr",
  });
  return "sent";
}

/** One status cycle's lookups. Returns how many were sent to Sonarr. */
export async function runTvdbRelookups(now: Date): Promise<number> {
  if (!(await getDailyRetryEnabled().catch(() => true))) return 0;
  const due = await prisma.request.findMany({
    where: {
      status: "failed",
      mediaType: "tv",
      arrId: null,
      lastError: { startsWith: NOT_ON_TVDB_PREFIX },
      dailyRetryCount: { lt: TVDB_RELOOKUP_MAX },
      AND: [inUsedApps()],
      OR: [{ lastDailyRetryAt: null }, { lastDailyRetryAt: { lt: new Date(now.getTime() - DAILY_RETRY_SPACING_MS) } }],
    },
    orderBy: [{ lastDailyRetryAt: "asc" }, { updatedAt: "desc" }],
    take: TVDB_RELOOKUPS_PER_CYCLE,
    select: { id: true },
  });
  let sent = 0;
  for (const { id } of due) {
    try {
      if ((await relookupOne(id, now)) === "sent") sent++;
    } catch (err) {
      log.debug("status-checker: TheTVDB lookup step failed", { requestId: id, err });
    }
  }
  return sent;
}
