import { arrFetch, ARR_TIMEOUT_MS } from "./_fetch";
import { jellyfinHeaders } from "@/lib/jellyfin-header";
import { serviceUrls } from "./urls";
import { env } from "@/lib/env";
import { jellyfinItemCache as itemCache } from "@/lib/cache";
import type { MediaType } from "@/types";

const base = () => serviceUrls.jellyfin();

// Previously a bare fetch with no timeout -- the one integration that
// never got migrated onto the shared arrFetch helper (see its header
// comment: Prowlarr/Bazarr had the same bug and would hang indefinitely
// on a slow/hung Jellyfin, e.g. mid-library-scan). This also gives
// Jellyfin circuit-breaker protection for free.
export async function health() {
  return arrFetch<string>("Jellyfin", base(), "/health", {
    timeoutMs: ARR_TIMEOUT_MS,
  });
}


/** The bits of a request the Watch link needs. */
export interface WatchTarget {
  mediaType: MediaType | string;
  externalId: string;
  title: string;
  year: string | null;
}

interface JellyfinItem {
  Id: string;
  Name?: string;
  ProductionYear?: number;
  ProviderIds?: Record<string, string>;
}

const ITEM_TYPES: Partial<Record<string, string>> = {
  movie: "Movie",
  tv: "Series",
  music: "MusicAlbum",
  // LazyLibrarian sends audiobooks to Jellyfin's AudioBook type.
  book: "Book,AudioBook",
};

/** Which ProviderIds key holds a request's externalId. */
const PROVIDER_KEY: Partial<Record<string, string>> = {
  movie: "Tmdb",
  tv: "Tmdb",
  music: "MusicBrainzReleaseGroup",
};

// Item ids don't change; a miss is retried after a few minutes (the
// library may simply not have scanned the new file yet).
const MISS_TTL_MS = 5 * 60 * 1000;

/** Jellyfin's search page for a title: the fallback when the item can't be found. */
export function jellyfinSearchUrl(title: string): string {
  return `${base().replace(/\/+$/, "")}/web/index.html#!/search.html?query=${encodeURIComponent(title)}`;
}

export function jellyfinItemUrl(itemId: string): string {
  return `${base().replace(/\/+$/, "")}/web/index.html#!/details?id=${encodeURIComponent(itemId)}`;
}

/**
 * Find the Jellyfin item for a request: search by title, then match the
 * TMDB / MusicBrainz id Jellyfin stores (ProviderIds), else a single exact
 * title + year match. Needs JELLYFIN_API_KEY; returns null without one, or
 * when nothing matches, or when Jellyfin can't be reached.
 */
export async function findJellyfinItemId(t: WatchTarget): Promise<string | null> {
  const key = env().JELLYFIN_API_KEY?.trim();
  const type = ITEM_TYPES[t.mediaType];
  if (!key || !type) return null;
  const cacheKey = `${t.mediaType}:${t.externalId}`;
  const cached = itemCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const qs = new URLSearchParams({
    searchTerm: t.title,
    includeItemTypes: type,
    recursive: "true",
    fields: "ProviderIds,ProductionYear",
    limit: "25",
  });
  let items: JellyfinItem[];
  try {
    const res = await arrFetch<{ Items?: JellyfinItem[] }>("Jellyfin", base(), `/Items?${qs}`, {
      timeoutMs: 8_000,
      headers: jellyfinHeaders(key),
    });
    items = Array.isArray(res?.Items) ? res.Items : [];
  } catch {
    return null; // not cached: try again next time
  }

  const providerKey = PROVIDER_KEY[t.mediaType];
  const want = t.externalId.toLowerCase();
  const byId = providerKey
    ? items.find((i) => {
        const ids = i.ProviderIds ?? {};
        const v = Object.entries(ids).find(([k]) => k.toLowerCase() === providerKey.toLowerCase())?.[1];
        return v?.toLowerCase() === want;
      })
    : undefined;
  const id = byId?.Id ?? matchByTitle(items, t);
  itemCache.set(cacheKey, id, id ? undefined : MISS_TTL_MS);
  return id;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Drops "(Deluxe Edition)", "[Remastered]" and the like. */
const bare = (s: string) => norm(s.replace(/\s*[([][^)\]]*[)\]]/g, ""));

/**
 * No id match: one item with the same title. Movies and shows must also
 * have the same year (remakes). Albums and books needn't: the year
 * Lexarr has (first release, first edition) is often not the year on the
 * copy in the library (a remaster, a later printing). If more than one
 * item matches, the year decides; if that doesn't leave one, no match.
 */
function matchByTitle(items: JellyfinItem[], t: WatchTarget): string | null {
  const strictYear = t.mediaType === "movie" || t.mediaType === "tv";
  const sameYear = (i: JellyfinItem) => !t.year || !i.ProductionYear || String(i.ProductionYear) === t.year;
  for (const same of [norm, bare]) {
    const want = same(t.title);
    if (!want) continue;
    let hits = items.filter((i) => i.Name && same(i.Name) === want);
    if (strictYear || hits.length > 1) hits = hits.filter(sameYear);
    if (hits.length === 1) return hits[0].Id;
    if (hits.length > 1) return null;
  }
  return null;
}

/** Where "Watch" should go: the item itself when it can be found, else a search. */
export async function watchUrl(t: WatchTarget): Promise<string> {
  const id = await findJellyfinItemId(t);
  return id ? jellyfinItemUrl(id) : jellyfinSearchUrl(t.title);
}
