/**
 * Admin "retry" of a failed, stalled or stuck-approved request: reset it to
 * approved and send it to its *arr again.
 *
 * Uses the same send path as a normal approval (sendToArrAndUpdateStatus),
 * so a retry carries the request's own releaseType / bookFormat -- the old
 * route-local copy dropped them, re-sending a single as a full album and an
 * audiobook as an ebook.
 *
 * No hard cap here (unlike the background auto-retry in status-checker/,
 * which caps at MAX_AUTO_RETRIES and uses its own `autoRetryCount`). A
 * manual retry is a deliberate, authenticated admin action -- rationing it
 * the same way an unattended loop needs to be rationed just meant an admin
 * who'd already fixed the underlying problem (rotated an API key,
 * restarted a dead *arr) had no way to try again short of cancelling and
 * asking the user to resubmit. The circuit breaker already stops a retry
 * from hammering a genuinely dead service.
 *
 * A title that isn't out yet isn't retried: it's parked as waiting for
 * release (with the date when known) and the retry count is left alone.
 * Its app grabs it when it comes out, and the status checker hands it to
 * the app once on release day.
 */
import { prisma } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { logAudit } from "@/lib/audit";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { sendToArrAndUpdateStatus } from "@/lib/services/request";
import { getMediaState } from "@/lib/arr/media-state";
import { log } from "@/lib/log";
import { isUnreleased } from "@/lib/pipeline-rules";
import { unreleasedMessage } from "@/lib/status-checker/shared";
import type { BookFormat, MediaType, MusicReleaseType } from "@/types";

const RETRYABLE = ["failed", "stalled", "approved", "downloading"];

export class RetryError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 500,
    message: string,
  ) {
    super(message);
    this.name = "RetryError";
  }
}

export interface RetryOutcome {
  /** Set when the title isn't out yet: the waiting message it now shows,
   *  instead of a retry. */
  waiting: string | null;
}

/**
 * Not out yet? Asks the app (movies, shows, music). Null when it's out,
 * when the app doesn't say, or when the app can't be reached: then the
 * retry goes ahead as before.
 */
async function waitingForRelease(request: {
  mediaType: string;
  arrId: number | null;
  externalId: string;
  externalId2: string | null;
  releaseType: string | null;
  bookFormat: string | null;
}): Promise<string | null> {
  if (!request.arrId || request.mediaType === "book") return null;
  try {
    const state = await getMediaState(request);
    return !state.available && state.unreleased ? unreleasedMessage(state.unreleased) : null;
  } catch (err: unknown) {
    log.debug("retry: release check failed, retrying anyway", { err });
    return null;
  }
}

export async function retryRequest(
  requestId: string,
  admin: { id: string; name: string },
): Promise<RetryOutcome> {
  const request = await prisma.request.findUnique({
    where: { id: requestId },
    include: { user: { select: { name: true } } },
  });
  if (!request) throw new RetryError(404, "Request not found");

  // failed / stalled, approved (covers "routing failed silently" and
  // "routed but never entered the download queue"), or downloading
  // (covers warnings.ts's "Orphaned download" -- marked downloading but
  // no longer found in any *arr queue; re-approving and resending gives
  // it a fresh dispatch instead of leaving the only offered action dead).
  if (!RETRYABLE.includes(request.status)) {
    throw new RetryError(400, `Cannot retry request with status: ${request.status}`);
  }

  // Not out yet: waiting, not failed. Park it at approved with the
  // reason (the status checker watches it there) and don't count a retry.
  const waiting = await waitingForRelease(request);
  if (waiting) {
    const parked = await updateRequestIfStatus(requestId, request.status, {
      status: "approved",
      lastError: waiting,
    });
    if (!parked) {
      throw new RetryError(409, "Request changed while retrying -- refresh and try again");
    }
    if (request.status !== "approved" || !isUnreleased(request.lastError)) {
      await prisma.pipelineEvent.create({
        data: {
          requestId,
          event: "approved",
          detail: JSON.stringify({ reason: `unreleased_on_retry_from_${request.status}` }),
        },
      });
    }
    void logAudit(admin.id, "retry_request", { type: "request", id: requestId }, { waiting });
    return { waiting };
  }

  // Guarded: a concurrent cancel or retry since we read it wins.
  const reset = await updateRequestIfStatus(requestId, request.status, {
    status: "approved",
    lastError: null,
    retryCount: { increment: 1 },
  });
  if (!reset) {
    throw new RetryError(409, "Request changed while retrying -- refresh and try again");
  }
  const attempt = request.retryCount + 1;

  await prisma.pipelineEvent.create({
    data: {
      requestId,
      event: "retried",
      detail: JSON.stringify({ retryCount: attempt, previousStatus: request.status }),
    },
  });
  void logAudit(admin.id, "retry_request", { type: "request", id: requestId }, { retryCount: attempt });

  const arrError = await sendToArrAndUpdateStatus(
    { ...request, status: "approved" },
    {
      mediaType: request.mediaType as MediaType,
      externalId: request.externalId,
      artistId: request.externalId2 || undefined,
      title: request.title,
      userName: request.user?.name || "Unknown",
      posterUrl: request.posterPath || undefined,
      releaseType: (request.releaseType as MusicReleaseType | null) || undefined,
      bookFormat: (request.bookFormat as BookFormat | null) || undefined,
    },
  );
  if (arrError) throw new RetryError(500, arrError);

  void notify({
    event: "retried",
    title: request.title,
    mediaType: request.mediaType as MediaType,
    status: "approved",
    user: admin.name,
    detail: `Retry #${attempt}`,
  });
  return { waiting: null };
}

/** Most requests one "Retry all failed" press will re-send. */
export const RETRY_ALL_LIMIT = 25;

export interface RetryAllResult {
  tried: number;
  sent: number;
  /** Not out yet: now shown as waiting for release instead of retried. */
  waiting: { id: string; title: string; message: string }[];
  /** Requests that failed again, with the (raw, admin-only) reason. */
  stillFailing: { id: string; title: string; error: string }[];
  /** Failed requests left for another press because of RETRY_ALL_LIMIT. */
  remaining: number;
}

/**
 * Admin "Retry all failed": retryRequest for every failed request (oldest
 * update first), one at a time so the *arrs aren't hit with a burst.
 * Optional mediaType narrows it ("book" after fixing LazyLibrarian).
 */
export async function retryAllFailed(
  admin: { id: string; name: string },
  mediaType?: MediaType,
): Promise<RetryAllResult> {
  const where = { status: "failed", ...(mediaType ? { mediaType } : {}) };
  const failed = await prisma.request.findMany({
    where,
    orderBy: { updatedAt: "asc" },
    take: RETRY_ALL_LIMIT,
    select: { id: true, title: true },
  });
  const result: RetryAllResult = { tried: 0, sent: 0, waiting: [], stillFailing: [], remaining: 0 };
  for (const r of failed) {
    result.tried++;
    try {
      const { waiting } = await retryRequest(r.id, admin);
      if (waiting) result.waiting.push({ id: r.id, title: r.title, message: waiting });
      else result.sent++;
    } catch (err: unknown) {
      result.stillFailing.push({ id: r.id, title: r.title, error: err instanceof Error ? err.message : String(err) });
    }
  }
  result.remaining = Math.max(0, (await prisma.request.count({ where })) - result.stillFailing.length);
  void logAudit(admin.id, "retry_all_failed", { type: "request", id: mediaType ?? "all" }, {
    tried: result.tried,
    sent: result.sent,
    waiting: result.waiting.length,
  });
  return result;
}
