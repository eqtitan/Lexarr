/**
 * Pieces every part of the status checker shares: which requests count as
 * sent to an *arr, the cycle's result shape, and the "move to available"
 * and stall-reason helpers used by both the poller and the webhooks.
 */
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { notify } from "@/lib/notifications";
import { updateRequestIfStatus } from "@/lib/request-transition";
import * as lazylibrarian from "@/lib/arr/lazylibrarian";
import { IN_THEATERS_MESSAGE } from "@/lib/pipeline-rules";
import { availableMediaTypes } from "@/lib/arr/configured";
import type { MediaType } from "@/types";
import type { Prisma } from "@prisma/client";

/**
 * "This request reached its *arr." Movies, shows and music carry the *arr's
 * numeric id in arrId. Books carry LazyLibrarian's id in externalId2, which
 * since OpenLibrary is text ("OL15992072W"), so their arrId is null. Before
 * this, every check below filtered on arrId alone and never looked at those
 * books again: they sat at "downloading" after LazyLibrarian had them.
 * "0" is what 0.28.0 and earlier wrote for an id that didn't parse.
 */
export const SENT_TO_ARR: Prisma.RequestWhereInput = {
  OR: [
    { arrId: { not: null } },
    { mediaType: "book", externalId2: { not: null, notIn: ["0"] } },
  ],
};

/** Requests whose *arr app this install still uses (its API key is set):
 *  polling one whose app was removed would only fail every minute. */
export function inUsedApps(): Prisma.RequestWhereInput {
  return { mediaType: { in: availableMediaTypes() } };
}

export interface StatusCheckResult {
  updated: number;
  autoRetried: number;
  autoFailed: number;
  /** failed/stalled requests the late-arrival sweep found on disk. */
  lateArrivals: number;
}

/** Automatic send attempts for an approved request that never reached an *arr. */
export const MAX_AUTO_RETRIES = 3;

/**
 * Format a duration (ms) as a short human string like "14h" or "3d".
 */
export function ageLabel(ms: number): string {
  const hrs = Math.floor(ms / 3_600_000);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

/** Tail of the stall reason every media type got before 0.28.3. */
export const LEGACY_NO_SOURCES = "indexers returned nothing";

/**
 * Why a book stalled, in words the requester can act on. "Indexers
 * returned nothing" was wrong for most books: LazyLibrarian usually found
 * copies and every download died (seven dead torrents for one title, found
 * live 2026-11-17). Shown to the requester and the admin as lastError.
 */
export async function bookStallReason(
  req: { externalId2: string | null; arrId: number | null; bookFormat: string | null },
  ageMs: number,
): Promise<string> {
  const still = "LazyLibrarian is still searching";
  const bookId = req.externalId2 && req.externalId2 !== "0" ? req.externalId2 : req.arrId ? String(req.arrId) : "";
  const llType = req.bookFormat === "audiobook" ? "AudioBook" : "eBook";
  const attempts = bookId
    ? await lazylibrarian.getBookAttempts(bookId, llType).catch((err: unknown) => {
        log.debug("status-checker: LazyLibrarian history unavailable", { err });
        return null;
      })
    : null;
  if (!attempts || attempts.tried === 0) return `No copy found after ${ageLabel(ageMs)} — ${still}`;
  const n = attempts.tried;
  return `Tried ${n} download${n === 1 ? "" : "s"} in ${ageLabel(ageMs)}, none finished — ${still}`;
}

/**
 * Move a request to "available" and notify its owner -- once. Shared by
 * the poller and the webhook path, which can both see the same import at
 * the same moment; only the caller whose guarded write lands sends the
 * event and notification.
 *
 * `opts.notifyOwner: false` records the move without telling anyone
 * (the late-arrival sweep uses it for titles that failed long ago).
 * `opts.detail` is stored on the pipeline event.
 */
export async function markAvailable(
  req: { id: string; userId: string; title: string; mediaType: string; posterPath: string | null },
  fromStatus: string,
  now: Date,
  opts: { notifyOwner?: boolean; detail?: Record<string, unknown> } = {},
): Promise<boolean> {
  const moved = await updateRequestIfStatus(req.id, fromStatus, {
    status: "available",
    availableAt: now,
    lastCheckedAt: now,
    lastError: null,
    checkFailingSince: null,
  });
  if (!moved) return false;

  await prisma.pipelineEvent.create({
    data: {
      requestId: req.id,
      event: "available",
      detail: opts.detail ? JSON.stringify(opts.detail) : undefined,
    },
  });
  if (opts.notifyOwner === false) return true;
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { name: true },
  });
  void notify({
    event: "available",
    title: req.title,
    mediaType: req.mediaType as MediaType,
    status: "available",
    user: user?.name || "Unknown",
    posterUrl: req.posterPath || undefined,
  });
  return true;
}

/** The parked-at-"approved" reason for a title that isn't out yet. Every
 *  string here must match a prefix in pipeline-rules.ts's
 *  UNRELEASED_ERROR_PREFIXES, so the dashboard treats it as waiting. */
export function unreleasedMessage(u: { releaseDate: string | null; inTheaters?: boolean }): string {
  if (u.releaseDate) return `Awaiting release: ${u.releaseDate}`;
  if (u.inTheaters) return IN_THEATERS_MESSAGE;
  return "Not yet released (no release date announced)";
}
