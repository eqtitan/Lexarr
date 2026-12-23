/**
 * Shared status-checking logic.
 * Polls *arr apps and updates request statuses in the database.
 * Used by: /api/status (admin), /api/admin/dashboard (piggyback),
 *          instrumentation.ts (background interval), and webhook handlers.
 *
 * 2026-04 — stuck-download detection hardening:
 *   - Errors inside the per-request loop now write lastError + lastCheckedAt
 *     instead of being silently swallowed (items previously became invisible
 *     to Tier B because lastCheckedAt stayed NULL).
 *   - Tier B now includes books (was movie/tv/music only).
 *   - Tier B's stale filter now also matches lastCheckedAt IS NULL.
 *   - New diagnostic rule: monitored + not-in-queue + percent<100 + age>12h
 *     is flagged as stalled with reason "No releases found after <N>h".
 *   - Unreleased detection broadened to movies with status==="announced"
 *     and no known release dates.
 *   - arrId identity guard: detects when the *arr's ID has been reused for
 *     a different title (deletion + re-add) and marks request failed with
 *     a clear reason instead of silently tracking the wrong item.
 *
 * Layout (split from one 980-line file in 0.35, same behaviour):
 *   index.ts          one cycle, in order: poll, Tier B, A, C, D, late arrivals
 *   poll.ts           step 1, the per-request check of active requests
 *   escalation.ts     the escalation tiers (B: stalled, A: auto-retry,
 *                     C: stalled too long, D: can't be checked)
 *   late-arrivals.ts  failed/stalled titles the *arr got anyway
 *   webhook.ts        instant checks from *arr import webhooks
 *   shared.ts         helpers the parts share
 */
import type { StatusCheckResult } from "./shared";
import { pollActiveRequests } from "./poll";
import { flagStalledDownloads, retryUndispatched, failLongStalled, failUncheckable } from "./escalation";
import { sweepLateArrivals } from "./late-arrivals";
import { runDailyRetries } from "./daily-retry";
import { runTvdbRelookups } from "./tvdb-relookup";

export { SENT_TO_ARR, bookStallReason } from "./shared";
export type { StatusCheckResult } from "./shared";
export {
  LATE_ARRIVAL_RECHECK_MS,
  LATE_ARRIVAL_WINDOW_MS,
  LATE_ARRIVAL_NOTIFY_MS,
  _resetLateArrivalCache,
} from "./late-arrivals";
export { checkSingleRequest, checkMusicImport } from "./webhook";

// The cycle currently running, if any. A cycle makes one *arr call per
// active request with a 15s timeout each, so with an *arr down it can
// outlast the 60s interval; overlapping cycles would double every
// transition's side effects.
let inFlight: Promise<StatusCheckResult> | null = null;

/**
 * Check all active requests and update their statuses.
 *
 * Only one cycle runs at a time: a call made while a cycle is running
 * (the background interval, the admin "check now" button, the dashboard
 * piggyback) joins that cycle and gets its result. Every write is
 * guarded on the status the cycle read (updateRequestIfStatus), so a
 * concurrent admin action or webhook always wins over a stale snapshot.
 */
export function checkAndUpdateStatuses(): Promise<StatusCheckResult> {
  if (!inFlight) {
    inFlight = runStatusCheck().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function runStatusCheck(): Promise<StatusCheckResult> {
  const now = new Date();
  const updated = await pollActiveRequests(now);
  await flagStalledDownloads(now);
  const autoRetried = await retryUndispatched(now);
  const autoFailed = (await failLongStalled(now)) + (await failUncheckable(now));
  const lateArrivals = await sweepLateArrivals(now);
  await runDailyRetries(now);
  await runTvdbRelookups(now);
  return { updated, autoRetried, autoFailed, lateArrivals };
}

// Dead-download cleanup lives in dead-downloads.ts (issue 28); re-exported
// here because instrumentation.ts imports it from the status checker.
export { cleanDeadDownloads } from "../dead-downloads";
