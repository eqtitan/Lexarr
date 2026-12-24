/** watchTargetFor: adds what Radarr / Sonarr know about a request. */
import { describe, it, expect, vi, beforeEach } from "vitest";

const series = vi.fn();
const movies = vi.fn();
vi.mock("@/lib/arr/sonarr", () => ({ getAllSeriesCached: () => series() }));
vi.mock("@/lib/arr/radarr", () => ({ getAllMoviesCached: () => movies() }));

beforeEach(() => {
  process.env.ARR_HOST = "http://arr.test";
  process.env.SONARR_API_KEY = "s";
  process.env.RADARR_API_KEY = "r";
  series.mockResolvedValue([
    { id: 9, tmdbId: 31911, tvdbId: 85249, imdbId: "tt1355642", title: "Fullmetal Alchemist: Brotherhood", path: "/tv/FMAB" },
  ]);
  movies.mockResolvedValue([{ id: 3, tmdbId: 438631, hasFile: true, imdbId: "tt1160419", title: "Dune", path: "/movies/Dune (2021)" }]);
});

const req = { externalId: "31911", title: "FMA:B", year: "2009" };

describe("watchTargetFor", () => {
  it("adds Sonarr's ids, title and folder for a show, by the request's Sonarr id", async () => {
    const { watchTargetFor } = await import("@/lib/watch-target");
    expect((await watchTargetFor({ ...req, mediaType: "tv", arrId: 9 })).alt).toEqual({
      tvdbId: "85249",
      imdbId: "tt1355642",
      title: "Fullmetal Alchemist: Brotherhood",
      path: "/tv/FMAB",
    });
  });

  it("adds Radarr's for a movie, by TMDB id when there's no Radarr id", async () => {
    const { watchTargetFor } = await import("@/lib/watch-target");
    const t = await watchTargetFor({ mediaType: "movie", externalId: "438631", title: "Dune", year: "2021", arrId: null });
    expect(t.alt).toEqual({ imdbId: "tt1160419", title: "Dune", path: "/movies/Dune (2021)" });
  });

  it("goes on without them when the app can't be reached or isn't set up", async () => {
    series.mockRejectedValue(new Error("down"));
    const { watchTargetFor } = await import("@/lib/watch-target");
    expect((await watchTargetFor({ ...req, mediaType: "tv", arrId: 9 })).alt).toBeUndefined();
    delete process.env.RADARR_API_KEY;
    const t = await watchTargetFor({ mediaType: "movie", externalId: "438631", title: "Dune", year: "2021", arrId: 3 });
    expect(t.alt).toBeUndefined();
    expect(movies).not.toHaveBeenCalled();
  });
});
