/**
 * What the Watch link needs to find a request's item in Jellyfin. Movies
 * and shows also get what Radarr or Sonarr know about them (TheTVDB and
 * IMDb ids, their own title, their folder), for Jellyfin items that carry
 * no TMDB id or a different name. Best effort: without the app, or when it
 * can't be reached, the request's own id and title are used as before.
 */
import { arrConfigured } from "@/lib/arr/configured";
import { getAllMoviesCached } from "@/lib/arr/radarr";
import { getAllSeriesCached } from "@/lib/arr/sonarr";
import type { WatchTarget } from "@/lib/arr/jellyfin";
import { log } from "@/lib/log";

interface RequestForWatch {
  mediaType: string;
  externalId: string;
  title: string;
  year: string | null;
  arrId: number | null;
}

export async function watchTargetFor(r: RequestForWatch): Promise<WatchTarget> {
  const target: WatchTarget = { mediaType: r.mediaType, externalId: r.externalId, title: r.title, year: r.year };
  const tmdbId = Number(r.externalId);
  try {
    if (r.mediaType === "tv" && arrConfigured("sonarr")) {
      const s = (await getAllSeriesCached()).find((x) => (r.arrId ? x.id === r.arrId : x.tmdbId === tmdbId));
      if (s) target.alt = { tvdbId: s.tvdbId ? String(s.tvdbId) : undefined, imdbId: s.imdbId, title: s.title, path: s.path };
    } else if (r.mediaType === "movie" && arrConfigured("radarr")) {
      const m = (await getAllMoviesCached()).find((x) => (r.arrId ? x.id === r.arrId : x.tmdbId === tmdbId));
      if (m) target.alt = { imdbId: m.imdbId, title: m.title, path: m.path };
    }
  } catch (err: unknown) {
    log.debug("watch: couldn't read the app's record", { err });
  }
  return target;
}
