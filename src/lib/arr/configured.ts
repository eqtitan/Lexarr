/**
 * Which of Radarr, Sonarr and Lidarr this install uses.
 *
 * Each is optional: an install with only Radarr (movies) is fine. One is
 * "set up" when its API key is set; env.ts insists on at least one. Every
 * path that talks to them checks here first, so a missing app is skipped
 * quietly (not shown as "down", no failed calls), and the matching media
 * type isn't offered in search.
 *
 * Installs that set all three keys -- everyone before this existed -- see
 * no difference.
 */
import { env } from "@/lib/env";
import type { MediaType } from "@/types";

export type ArrApp = "radarr" | "sonarr" | "lidarr";

const KEY: Record<ArrApp, "RADARR_API_KEY" | "SONARR_API_KEY" | "LIDARR_API_KEY"> = {
  radarr: "RADARR_API_KEY",
  sonarr: "SONARR_API_KEY",
  lidarr: "LIDARR_API_KEY",
};

export const ARR_LABEL: Record<ArrApp, string> = { radarr: "Radarr", sonarr: "Sonarr", lidarr: "Lidarr" };

export function arrConfigured(app: ArrApp): boolean {
  return !!env()[KEY[app]]?.trim();
}

/** The *arr app a media type is sent to (books go to LazyLibrarian). */
export const ARR_FOR: Partial<Record<MediaType, ArrApp>> = { movie: "radarr", tv: "sonarr", music: "lidarr" };

/** Can this install take requests of this type? Books keep their own rules. */
export function mediaTypeAvailable(type: MediaType): boolean {
  const app = ARR_FOR[type];
  return app ? arrConfigured(app) : true;
}

/** Media types this install offers, in display order. */
export function availableMediaTypes(): MediaType[] {
  return (["movie", "tv", "music", "book"] as MediaType[]).filter(mediaTypeAvailable);
}

/** Thrown instead of calling an app that has no API key. */
export class ArrNotConfiguredError extends Error {
  constructor(public readonly app: ArrApp) {
    super(`${ARR_LABEL[app]} isn't set up on this Lexarr (${KEY[app]} is empty)`);
    this.name = "ArrNotConfiguredError";
  }
}
