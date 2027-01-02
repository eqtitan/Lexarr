/**
 * The Radarr client against a small in-memory Radarr: adding a movie (new,
 * already there, unknown), the quality profile and folder it picks, the
 * search and unmonitor calls, and how errors surface.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { _resetAllBreakers } from "@/lib/arr/circuit-breaker";
import { libraryCache } from "@/lib/cache";
import { ArrApiError } from "@/lib/arr/_fetch";

process.env.ARR_HOST = "http://arr.test";
process.env.RADARR_API_KEY = "radarr-key";

const DUNE = { title: "Dune", tmdbId: 438631, year: 2021, images: [] };
const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Call {
  method: string;
  path: string;
  body: unknown;
  key: string | null;
}
let calls: Call[];
let movies: Record<string, unknown>[];
let lookupResults: unknown[];
let failWith: number | null;

beforeEach(() => {
  _resetAllBreakers();
  libraryCache.delete("radarr:movies");
  calls = [];
  movies = [];
  lookupResults = [DUNE];
  failWith = null;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ method, path: url.pathname + url.search, body, key: headers.get("X-Api-Key") });
    if (failWith) return json({ message: "nope" }, failWith);
    const p = url.pathname;
    if (p === "/api/v3/movie" && method === "GET") {
      const tmdb = url.searchParams.get("tmdbId");
      return json(tmdb ? movies.filter((m) => String(m.tmdbId) === tmdb) : movies);
    }
    if (p === "/api/v3/movie" && method === "POST") {
      const added = { ...(body as object), id: movies.length + 1, hasFile: false };
      movies.push(added);
      return json(added, 201);
    }
    if (p === "/api/v3/movie/lookup") return json(lookupResults);
    if (p === "/api/v3/qualityprofile")
      return json([
        { id: 1, name: "Any" },
        { id: 4, name: "HD-1080p" },
        { id: 7, name: "WEB 1080p" },
      ]);
    if (p === "/api/v3/rootfolder") return json([{ path: "/data/torrents" }, { path: "/data/media/movies" }]);
    const one = p.match(/^\/api\/v3\/movie\/(\d+)$/);
    if (one) {
      const m = movies.find((x) => x.id === Number(one[1]));
      if (!m) return json({ message: "NotFound" }, 404);
      if (method === "PUT") Object.assign(m, body);
      return json(m);
    }
    if (p === "/api/v3/command") return json({ id: 99, name: (body as { name: string }).name }, 201);
    throw new Error(`unexpected ${method} ${p}`);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const radarr = () => import("@/lib/arr/radarr");

describe("Radarr client", () => {
  it("adds a new movie: monitored, searched, the capped WEB profile, the media folder, with the API key", async () => {
    const { addMovie } = await radarr();
    const r = await addMovie(DUNE.tmdbId, DUNE.title);
    expect(r).toMatchObject({ id: 1, alreadyExists: false, qualityProfileId: 7, rootFolderPath: "/data/media/movies" });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toMatchObject({
      tmdbId: DUNE.tmdbId,
      qualityProfileId: 7,
      rootFolderPath: "/data/media/movies",
      monitored: true,
      addOptions: { searchForMovie: true },
    });
    expect(calls.every((c) => c.key === "radarr-key")).toBe(true);
  });

  it.each([
    ["in theaters, no home date", { ...DUNE, year: 2099, inCinemas: "2099-12-16T00:00:00Z" }, "released"],
    ["out at home", { ...DUNE, digitalRelease: "2021-10-22T00:00:00Z" }, "released"],
    ["announced, no dates", { ...DUNE, year: 2099 }, "released"],
    ["an older film with no dates at all", { ...DUNE, year: 1950 }, "tba"],
  ])("lets Radarr grab only home releases: %s", async (_name, movie, expected) => {
    lookupResults = [{ ...movie, minimumAvailability: "tba" }];
    const { addMovie } = await radarr();
    await addMovie(DUNE.tmdbId, DUNE.title);
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ minimumAvailability: expected });
  });

  it("uses the quality profile the user picked", async () => {
    const { addMovie } = await radarr();
    expect(await addMovie(DUNE.tmdbId, DUNE.title, 4)).toMatchObject({ qualityProfileId: 4 });
  });

  it("returns a movie Radarr already has without adding it again", async () => {
    movies.push({ id: 12, tmdbId: DUNE.tmdbId, hasFile: true });
    const { addMovie } = await radarr();
    expect(await addMovie(DUNE.tmdbId, DUNE.title)).toEqual({ id: 12, alreadyExists: true, hasFile: true });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("says so when Radarr's lookup doesn't know the movie", async () => {
    lookupResults = [];
    const { addMovie } = await radarr();
    await expect(addMovie(1, "Nothing")).rejects.toThrow(/not found in Radarr lookup/);
  });

  it("drops the cached library after adding, so the new movie shows at once", async () => {
    const { addMovie, getAllMoviesCached } = await radarr();
    expect(await getAllMoviesCached()).toEqual([]);
    await addMovie(DUNE.tmdbId, DUNE.title);
    expect((await getAllMoviesCached()).map((m) => m.tmdbId)).toEqual([DUNE.tmdbId]);
  });

  it("asks Radarr to search for one movie", async () => {
    const { searchMovie } = await radarr();
    await searchMovie(12);
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/api/v3/command", body: { name: "MoviesSearch", movieIds: [12] } });
  });

  it("unmonitors by sending the whole movie back", async () => {
    movies.push({ id: 3, tmdbId: 1, title: "X", monitored: true, path: "/m/X" });
    const { setMovieMonitored } = await radarr();
    await setMovieMonitored(3, false);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { id: 3, title: "X", path: "/m/X", monitored: false } });
  });

  it("surfaces Radarr's answer as an ArrApiError with its status", async () => {
    failWith = 401;
    const { getMovie } = await radarr();
    const err = await getMovie(1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArrApiError);
    expect((err as ArrApiError).status).toBe(401);
  });

  it("makes no call at all when Radarr isn't set up", async () => {
    delete process.env.RADARR_API_KEY;
    try {
      const { getMovie } = await radarr();
      await expect(getMovie(1)).rejects.toThrow();
      expect(calls).toHaveLength(0);
    } finally {
      process.env.RADARR_API_KEY = "radarr-key";
    }
  });
});
