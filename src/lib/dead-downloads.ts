/**
 * Dead-download cleanup (issue 28, reported by matthew-hakes).
 *
 * Every 15 minutes (instrumentation.ts) Lexarr reads the Radarr, Sonarr and
 * Lidarr queues and removes downloads that will never import, from the
 * download client, with a blocklist so the *arr picks another release.
 *
 * Before 0.34.0 it removed every queue item marked "warning" whose *grab*
 * was 2h+ old. That also deleted finished downloads that only needed a
 * manual import, started the clock at the grab instead of the warning, and
 * tried once per Sonarr episode record of a season pack (404 storms).
 *
 * Now:
 * - Each download is sorted (classifyQueueItem):
 *     dead          the client failed it, lost files, or it stalled before
 *                   finishing; the *arr marked it failed
 *     needs-import  it finished but is waiting on a person
 *                   (importPending / importBlocked); NEVER removed in the
 *                   default mode, shown on the dashboard instead
 *     ok            anything else
 * - The grace period counts from when Lexarr first saw the problem, kept in
 *   memory. A restart starts the clock again, which can only delay a
 *   removal, never bring one forward.
 * - Queue records are grouped by downloadId, so a season pack is one
 *   download and one removal.
 * - Every page of the queue is read, not just the first 50 records.
 * - Each removal is logged with its reason and, when it belongs to a
 *   Lexarr request, written to that request's history.
 *
 * LEXARR_DEAD_DOWNLOAD_CLEANUP: off | dead-only (default) | all-warnings
 * (all-warnings also removes needs-import downloads: the old behaviour,
 * but with the new clock and grouping). LEXARR_DEAD_DOWNLOAD_GRACE_HOURS
 * (default 2).
 */
import { prisma } from "./db";
import { log } from "./log";
import { env, type Env } from "./env";
import * as radarr from "./arr/radarr";
import * as sonarr from "./arr/sonarr";
import * as lidarr from "./arr/lidarr";
import { ArrApiError } from "./arr/_fetch";
import { arrConfigured } from "./arr/configured";
import type { ArrQueueRecord } from "@/types/external-apis";

export type CleanupMode = "off" | "dead-only" | "all-warnings";
export type QueueVerdict = "ok" | "dead" | "needs-import";
export type QueueSource = "radarr" | "sonarr" | "lidarr";

export const DEFAULT_GRACE_HOURS = 2;

/** Mode from LEXARR_DEAD_DOWNLOAD_CLEANUP; anything unrecognised is the safe default. */
export function cleanupMode(e: Env = env()): CleanupMode {
  const v = (e.LEXARR_DEAD_DOWNLOAD_CLEANUP ?? "").trim().toLowerCase();
  if (v === "off" || v === "false" || v === "0" || v === "no") return "off";
  if (v === "all-warnings" || v === "all") return "all-warnings";
  return "dead-only";
}

/** Grace period in ms from LEXARR_DEAD_DOWNLOAD_GRACE_HOURS (hours, fractions allowed). */
export function graceMs(e: Env = env()): number {
  const raw = (e.LEXARR_DEAD_DOWNLOAD_GRACE_HOURS ?? "").trim();
  const hours = raw === "" ? NaN : Number(raw);
  return (Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_GRACE_HOURS) * 60 * 60 * 1000;
}

const lower = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/** Finished downloading (the *arr says so, or nothing is left to fetch). */
function isFinished(item: ArrQueueRecord): boolean {
  if (lower(item.status) === "completed") return true;
  return typeof item.size === "number" && item.size > 0 && item.sizeleft === 0;
}

/**
 * Sort one queue record. Conservative: anything finished is only "dead" when
 * the *arr itself has marked it failed; otherwise a finished download with a
 * problem waits for a person.
 */
export function classifyQueueItem(item: ArrQueueRecord): QueueVerdict {
  const state = lower(item.trackedDownloadState);
  const tracked = lower(item.trackedDownloadStatus);
  const status = lower(item.status);

  // The *arr gave up on it (failed download handling).
  if (state === "failedpending" || state === "failed") return "dead";

  const problem = tracked === "warning" || tracked === "error" || status === "failed" || status === "warning";
  if (!problem) return "ok";

  if (isFinished(item)) {
    // Imported or importing right now: leave it alone.
    if (state === "imported" || state === "importing") return "ok";
    // importPending / importBlocked, or any other finished-with-a-problem.
    return "needs-import";
  }

  // Not finished and something is wrong: errored, stalled, files missing,
  // failed repair. These won't fix themselves.
  return "dead";
}

/** Readable reason for logs and history. */
export function problemText(item: ArrQueueRecord): string {
  const msgs = (item.statusMessages ?? []).flatMap((m) => m.messages ?? (m.title ? [m.title] : []));
  const parts = [item.errorMessage, ...msgs].filter((s): s is string => !!s && !!s.trim());
  const text = parts.length
    ? parts.join("; ")
    : `status ${item.status || "?"}, ${item.trackedDownloadState || "?"}/${item.trackedDownloadStatus || "?"}`;
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

export interface Download {
  source: QueueSource;
  key: string;
  /** The queue record used for the removal (any record removes the whole download). */
  first: ArrQueueRecord;
  records: ArrQueueRecord[];
  verdict: QueueVerdict;
}

const RANK: Record<QueueVerdict, number> = { ok: 0, "needs-import": 1, dead: 2 };

/**
 * Group one service's records into downloads. A download's verdict is the
 * mildest among its records that have a problem, so one importable episode
 * record keeps a season pack from being treated as dead.
 */
export function groupDownloads(source: QueueSource, records: ArrQueueRecord[]): Download[] {
  const map = new Map<string, Download>();
  for (const r of records) {
    const key = `${source}:${r.downloadId || `queue-${r.id}`}`;
    const verdict = classifyQueueItem(r);
    const d = map.get(key);
    if (!d) {
      map.set(key, { source, key, first: r, records: [r], verdict });
      continue;
    }
    d.records.push(r);
    // needs-import beats dead beats ok-only (a download is ok only if all records are).
    if (d.verdict === "ok") d.verdict = verdict;
    else if (verdict !== "ok" && RANK[verdict] < RANK[d.verdict]) d.verdict = verdict;
  }
  return [...map.values()];
}

/** First time each download was seen with a problem, by Download.key. */
const problemSince = new Map<string, number>();
/** needs-import downloads already logged, so each is logged once. */
const reportedNeedsImport = new Set<string>();

/** Test hook. */
export function _resetDeadDownloadMemory(): void {
  problemSince.clear();
  reportedNeedsImport.clear();
}

export interface Decision {
  download: Download;
  action: "remove" | "wait" | "keep";
  /** How long Lexarr has seen the problem, ms. */
  problemForMs: number;
}

/**
 * Pure apart from the in-memory clock: decide what to do with each download.
 * Forgets downloads that no longer have a problem or left the queue.
 */
export function decide(downloads: Download[], mode: CleanupMode, grace: number, now: number): Decision[] {
  const seen = new Set<string>();
  const out: Decision[] = [];
  for (const d of downloads) {
    if (d.verdict === "ok") continue;
    seen.add(d.key);
    const since = problemSince.get(d.key) ?? now;
    problemSince.set(d.key, since);
    const problemForMs = now - since;
    const removable = d.verdict === "dead" || mode === "all-warnings";
    const action = !removable ? "keep" : problemForMs >= grace ? "remove" : "wait";
    out.push({ download: d, action, problemForMs });
  }
  for (const key of [...problemSince.keys()]) if (!seen.has(key)) problemSince.delete(key);
  for (const key of [...reportedNeedsImport]) if (!seen.has(key)) reportedNeedsImport.delete(key);
  return out;
}

const SERVICES: { source: QueueSource; name: string; full: () => Promise<ArrQueueRecord[]>; del: (id: number, blocklist?: boolean) => Promise<unknown> }[] = [
  // Filtered by arrConfigured() where used: an app with no API key is skipped.
  { source: "radarr", name: "Radarr", full: () => radarr.getFullQueue(), del: (id, b) => radarr.deleteQueueItem(id, b) },
  { source: "sonarr", name: "Sonarr", full: () => sonarr.getFullQueue(), del: (id, b) => sonarr.deleteQueueItem(id, b) },
  { source: "lidarr", name: "Lidarr", full: () => lidarr.getFullQueue(), del: (id, b) => lidarr.deleteQueueItem(id, b) },
];

/** Lexarr requests this download belongs to (movie / show / album or artist). */
async function requestIdsFor(d: Download): Promise<string[]> {
  const r = d.first;
  const where =
    d.source === "radarr" && r.movieId
      ? { mediaType: "movie", arrId: r.movieId }
      : d.source === "sonarr" && r.seriesId
        ? { mediaType: "tv", arrId: r.seriesId }
        : d.source === "lidarr" && (r.albumId || r.artistId)
          ? { mediaType: "music", arrId: { in: [r.albumId, r.artistId].filter((x): x is number => !!x) } }
          : null;
  if (!where) return [];
  const rows = await prisma.request.findMany({
    where: { ...where, status: { in: ["approved", "downloading", "stalled", "failed"] } },
    select: { id: true },
  });
  return rows.map((x) => x.id);
}

async function recordRemoval(d: Download, reason: string, problemForMs: number): Promise<void> {
  try {
    const ids = await requestIdsFor(d);
    if (ids.length === 0) return;
    const detail = JSON.stringify({
      service: d.source,
      release: d.first.title,
      verdict: d.verdict,
      reason,
      problemMinutes: Math.round(problemForMs / 60000),
      blocklisted: true,
    });
    await prisma.pipelineEvent.createMany({
      data: ids.map((requestId) => ({ requestId, event: "download_removed", detail })),
    });
  } catch (err: unknown) {
    log.warn("dead-downloads: couldn't record the removal on its request", { err });
  }
}

/**
 * One cleanup pass. Returns how many downloads were removed. Never throws
 * for a single service's failure.
 */
export async function cleanDeadDownloads(now = Date.now()): Promise<number> {
  const mode = cleanupMode();
  if (mode === "off") return 0;
  const grace = graceMs();

  const downloads: Download[] = [];
  const byService = new Map<QueueSource, (typeof SERVICES)[number]>();
  await Promise.all(
    SERVICES.filter((svc) => arrConfigured(svc.source)).map(async (svc) => {
      byService.set(svc.source, svc);
      try {
        downloads.push(...groupDownloads(svc.source, await svc.full()));
      } catch (err: unknown) {
        log.warn(`cleanDeadDownloads: ${svc.name} queue fetch failed`, { err });
      }
    }),
  );

  let removed = 0;
  for (const { download: d, action, problemForMs } of decide(downloads, mode, grace, now)) {
    const reason = problemText(d.first);
    if (action === "keep") {
      if (!reportedNeedsImport.has(d.key)) {
        reportedNeedsImport.add(d.key);
        log.info("cleanDeadDownloads: needs a manual import, not removing", {
          service: d.source,
          release: d.first.title,
          reason,
        });
      }
      continue;
    }
    if (action === "wait") continue;

    const svc = byService.get(d.source)!;
    try {
      await svc.del(d.first.id, true);
      removed++;
      problemSince.delete(d.key);
      log.info("cleanDeadDownloads: removed and blocklisted", {
        service: d.source,
        release: d.first.title,
        verdict: d.verdict,
        reason,
        problemMinutes: Math.round(problemForMs / 60000),
        records: d.records.length,
      });
      await recordRemoval(d, reason, problemForMs);
    } catch (err: unknown) {
      if (err instanceof ArrApiError && err.status === 404) {
        // Already gone (removed by hand or by the *arr): nothing to do.
        problemSince.delete(d.key);
        continue;
      }
      log.warn("cleanDeadDownloads: removing a dead download failed", { service: d.source, release: d.first.title, err });
    }
  }
  return removed;
}
