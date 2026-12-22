/**
 * Which of Radarr, Sonarr and Lidarr this install uses.
 *
 * Each is optional: an install with only Radarr (movies) is fine. One is
 * "set up" when it has an API key and an address, from .env or saved in
 * the app; a new install may have none yet until the setup guide is done. Every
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

const URL_VAR: Record<ArrApp, "RADARR_URL" | "SONARR_URL" | "LIDARR_URL"> = {
  radarr: "RADARR_URL",
  sonarr: "SONARR_URL",
  lidarr: "LIDARR_URL",
};

/** Set up = it has an API key and an address (its own, or ARR_HOST's).
 *  Either can come from .env or be saved in the app (src/lib/app-settings.ts). */
export function arrConfigured(app: ArrApp): boolean {
  const e = env();
  return !!e[KEY[app]]?.trim() && !!(e[URL_VAR[app]]?.trim() || e.ARR_HOST?.trim());
}

/** Movie and TV search runs on TMDB, so those need its key too. */
export function tmdbConfigured(): boolean {
  return !!env().TMDB_API_KEY?.trim();
}

/** The *arr app a media type is sent to (books go to LazyLibrarian). */
export const ARR_FOR: Partial<Record<MediaType, ArrApp>> = { movie: "radarr", tv: "sonarr", music: "lidarr" };

/** Can this install take requests of this type? Books keep their own rules. */
export function mediaTypeAvailable(type: MediaType): boolean {
  const app = ARR_FOR[type];
  if (!app) return true;
  if ((type === "movie" || type === "tv") && !tmdbConfigured()) return false;
  return arrConfigured(app);
}

/** Media types this install offers, in display order. */
export function availableMediaTypes(): MediaType[] {
  return (["movie", "tv", "music", "book"] as MediaType[]).filter(mediaTypeAvailable);
}

/** Thrown instead of calling an app that has no API key. */
export class ArrNotConfiguredError extends Error {
  constructor(public readonly app: ArrApp) {
    super(`${ARR_LABEL[app]} isn't set up on this Lexarr (no API key or address)`);
    this.name = "ArrNotConfiguredError";
  }
}
