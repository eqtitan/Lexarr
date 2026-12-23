/**
 * TV requests for chosen seasons: the season helpers, what Sonarr is sent
 * for a new show, and that a whole-series request is sent exactly as
 * before.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { _resetAllBreakers } from "@/lib/arr/circuit-breaker";
import { libraryCache } from "@/lib/cache";
import { normalizeSeasons, parseSeasons, describeSeasons } from "@/lib/seasons";

process.env.ARR_HOST = "http://arr.test";
process.env.SONARR_API_KEY = "sonarr-key";

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SHOW = {
  title: "Severance",
  tvdbId: 371980,
  tmdbId: 95396,
  seasons: [
    { seasonNumber: 0, monitored: false },
    { seasonNumber: 1, monitored: true },
    { seasonNumber: 2, monitored: true },
    { seasonNumber: 3, monitored: true },
  ],
};
let posted: Record<string, unknown>[];

beforeEach(() => {
  _resetAllBreakers();
  libraryCache.delete("sonarr:series");
  process.env.TMDB_API_KEY = "tmdb-key";
  posted = [];
  globalThis.fetch = vi.fn(async (input, init) => {
    const url = String(input);
    if (url.includes("themoviedb") || url.includes("/tv/")) return json({ tvdb_id: SHOW.tvdbId });
    if (url.endsWith("/api/v3/series") && init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return json({ id: 7 }, 201);
    }
    if (url.endsWith("/api/v3/series")) return json([]);
    if (url.includes("/api/v3/series/lookup")) return json([SHOW]);
    if (url.includes("/api/v3/qualityprofile")) return json([{ id: 1, name: "HD-1080p" }]);
    if (url.includes("/api/v3/rootfolder")) return json([{ path: "/media/tv" }]);
    throw new Error(`unexpected URL: ${url}`);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.TMDB_API_KEY;
});

describe("season helpers", () => {
  it("treats nothing or an empty list as the whole series", () => {
    expect(normalizeSeasons(undefined)).toBeNull();
    expect(normalizeSeasons(null)).toBeNull();
    expect(normalizeSeasons([])).toBeNull();
  });

  it("sorts and dedupes, and refuses anything that isn't a season number", () => {
    expect(normalizeSeasons([3, 1, 3])).toEqual([1, 3]);
    expect(normalizeSeasons([0])).toBe("invalid");
    expect(normalizeSeasons(["1"])).toBe("invalid");
    expect(normalizeSeasons("1,2")).toBe("invalid");
    expect(normalizeSeasons([1.5])).toBe("invalid");
  });

  it("reads what's stored, and says it in words", () => {
    expect(parseSeasons(null)).toBeNull();
    expect(parseSeasons("not json")).toBeNull();
    expect(parseSeasons("[1,2]")).toEqual([1, 2]);
    expect(describeSeasons([2])).toBe("Season 2");
    expect(describeSeasons([1, 2, 3])).toBe("Seasons 1–3");
    expect(describeSeasons([1, 3, 5, 6])).toBe("Seasons 1, 3 and 5–6");
  });
});

describe("addSeries with seasons", () => {
  it("monitors only the chosen seasons and not ones that come out later", async () => {
    const { addSeries } = await import("@/lib/arr/sonarr");
    await addSeries(SHOW.tmdbId, SHOW.title, 1, [2]);
    expect(posted[0].seasons).toEqual([
      { seasonNumber: 0, monitored: false },
      { seasonNumber: 1, monitored: false },
      { seasonNumber: 2, monitored: true },
      { seasonNumber: 3, monitored: false },
    ]);
    expect(posted[0]).toMatchObject({ monitored: true, monitorNewItems: "none", addOptions: { searchForMissingEpisodes: true } });
  });

  it("sends a whole-series request exactly as before", async () => {
    const { addSeries } = await import("@/lib/arr/sonarr");
    await addSeries(SHOW.tmdbId, SHOW.title, 1);
    expect(posted[0].seasons).toEqual(SHOW.seasons);
    expect(posted[0]).not.toHaveProperty("monitorNewItems");
  });
});
