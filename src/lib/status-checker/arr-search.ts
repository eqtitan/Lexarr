/**
 * Hand a request back to its app: ask Radarr, Sonarr, Lidarr or
 * LazyLibrarian to run its own search for it now. Lexarr never searches
 * indexers itself; the apps already watch for new releases of monitored
 * titles, and this only asks for an immediate look (on release day, on a
 * retry).
 *
 * A title the app no longer monitors is reported, not searched: someone
 * may have unmonitored it on purpose.
 */
import * as radarr from "@/lib/arr/radarr";
import * as sonarr from "@/lib/arr/sonarr";
import * as lidarr from "@/lib/arr/lidarr";
import * as lazylibrarian from "@/lib/arr/lazylibrarian";

export type ArrSearchOutcome = "searched" | "not_monitored" | "not_sent";

export interface ArrSearchTarget {
  mediaType: string;
  arrId: number | null;
  externalId2: string | null;
  releaseType: string | null;
  bookFormat: string | null;
}

/** Throws on an app error; callers treat that as "not this time". */
export async function askArrToSearch(req: ArrSearchTarget): Promise<ArrSearchOutcome> {
  if (req.mediaType === "book") {
    const bookId = req.externalId2 && req.externalId2 !== "0" ? req.externalId2 : req.arrId ? String(req.arrId) : null;
    if (!bookId) return "not_sent";
    await lazylibrarian.searchForBook(bookId, req.bookFormat === "audiobook" ? "AudioBook" : "eBook");
    return "searched";
  }
  const id = req.arrId;
  if (!id) return "not_sent";
  if (req.mediaType === "movie") {
    const movie = await radarr.getMovie(id);
    if (movie.monitored === false) return "not_monitored";
    await radarr.searchMovie(id);
    return "searched";
  }
  if (req.mediaType === "tv") {
    const series = await sonarr.getSeries(id);
    if (series.monitored === false) return "not_monitored";
    await sonarr.searchSeries(id);
    return "searched";
  }
  if (req.mediaType === "music") {
    if (req.releaseType) {
      const album = await lidarr.getAlbum(id);
      if (album.monitored === false) return "not_monitored";
      await lidarr.triggerAlbumSearch([id]);
      return "searched";
    }
    const artist = await lidarr.getArtist(id);
    if (artist.monitored === false) return "not_monitored";
    await lidarr.triggerArtistSearch(id);
    return "searched";
  }
  return "not_sent";
}

/** What to tell the admin when the app no longer monitors the title. */
export function notMonitoredMessage(mediaType: string): string {
  const app = mediaType === "movie" ? "Radarr" : mediaType === "tv" ? "Sonarr" : mediaType === "music" ? "Lidarr" : "LazyLibrarian";
  return `Not monitored in ${app} any more, so it won't be downloaded. Monitor it there, then retry.`;
}
