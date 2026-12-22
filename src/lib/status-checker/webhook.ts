/**
 * Webhook-triggered checks: Radarr/Sonarr/Lidarr tell Lexarr about an
 * import and the matching request is checked right away instead of on
 * the next 60s cycle.
 */
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import * as lidarr from "@/lib/arr/lidarr";
import { updateRequestIfStatus } from "@/lib/request-transition";
import { getMediaState } from "@/lib/arr/media-state";
import type { Prisma } from "@prisma/client";
import { markAvailable } from "./shared";
import { checkSingleLateArrival } from "./late-arrivals";

/**
 * Update a single request by its arrId and media type.
 * Used by webhook handlers for instant status updates.
 * `scope` narrows which rows that arrId may match (music: artist-wide
 * requests vs one release, whose arrIds are different Lidarr id spaces).
 */
export async function checkSingleRequest(
  mediaType: string,
  arrId: number,
  scope: Prisma.RequestWhereInput = {},
): Promise<boolean> {
  const request = await prisma.request.findFirst({
    where: {
      ...scope,
      mediaType,
      arrId,
      status: { in: ["approved", "downloading"] },
    },
  });

  if (!request) return checkSingleLateArrival(mediaType, arrId, scope);

  let isAvailable: boolean;
  let identityMismatch: string | null;
  try {
    // checkIdentity: true -- matches the poller (runStatusCheck), which
    // was the only path actually catching an *arr ID being reused for a
    // different title (deleted + re-added). Without it, a webhook firing
    // right after that happens could promote this request to "available"
    // based on an unrelated title's hasFile.
    const state = await getMediaState(request, { checkIdentity: true });
    isAvailable = state.available;
    identityMismatch = state.identityMismatch;
  } catch (err) {
    log.warn("status-checker: webhook-triggered check failed", { err });
    return false;
  }

  const now = new Date();

  if (identityMismatch) {
    const moved = await updateRequestIfStatus(request.id, request.status, {
      status: "failed",
      lastError: `Tracker drift — please re-request. ${identityMismatch}`,
      lastCheckedAt: now,
    });
    if (moved) {
      await prisma.pipelineEvent.create({
        data: {
          requestId: request.id,
          event: "failed",
          detail: JSON.stringify({ reason: "arrid_drift", note: identityMismatch }),
        },
      });
    }
    return moved;
  }

  if (isAvailable) {
    return markAvailable(request, request.status, now);
  }
  if (request.status === "approved") {
    const moved = await updateRequestIfStatus(request.id, "approved", {
      status: "downloading",
      lastCheckedAt: now,
      lastError: null,
    });
    if (!moved) return false;
    await prisma.pipelineEvent.create({
      data: { requestId: request.id, event: "downloading" },
    });
    return true;
  }

  return false;
}

/**
 * Lidarr import webhook. Lidarr names the artist, not the album, but music
 * requests come in two kinds with different ids in arrId: artist-wide ones
 * (no releaseType) hold the Lidarr *artist* id, release requests (album,
 * EP, single) hold the Lidarr *album* id. Matching every request on the
 * artist id missed all release requests, and could check an unrelated
 * release whose album id happened to equal it (artist 9 vs album 9, found
 * live 2026-11-17) and flag it as tracker drift. Release requests carry
 * the artist's MusicBrainz id in externalId2, so they're found by that.
 */
export async function checkMusicImport(artistId: number, artistMbid?: string | null): Promise<boolean> {
  let updated = await checkSingleRequest("music", artistId, { releaseType: null });

  const mbid = artistMbid || (await lidarr.getArtist(artistId))?.foreignArtistId;
  if (!mbid) return updated;
  const releases = await prisma.request.findMany({
    where: {
      mediaType: "music",
      releaseType: { not: null },
      externalId2: mbid,
      arrId: { not: null },
      status: { in: ["approved", "downloading", "failed", "stalled"] },
    },
    select: { id: true, arrId: true },
  });
  for (const r of releases) {
    if (await checkSingleRequest("music", r.arrId!, { id: r.id })) updated = true;
  }
  return updated;
}
