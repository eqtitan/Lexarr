import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const items = (list: unknown[]) =>
  new Response(JSON.stringify({ Items: list }), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(async () => {
  process.env.JELLYFIN_URL = "http://jf.test:8096";
  process.env.JELLYFIN_API_KEY = "jf-key-12345678";
  (await import("@/lib/cache")).jellyfinItemCache.clear();
  (await import("@/lib/arr/circuit-breaker"))._resetAllBreakers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.JELLYFIN_API_KEY;
});

const dune = { mediaType: "movie", externalId: "438631", title: "Dune", year: "2021" };

describe("watchUrl", () => {
  it("opens the item whose TMDB id matches, sending the API key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      items([
        { Id: "old", Name: "Dune", ProductionYear: 1984, ProviderIds: { Tmdb: "841" } },
        { Id: "new", Name: "Dune", ProductionYear: 2021, ProviderIds: { Tmdb: "438631" } },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(await watchUrl(dune)).toBe("http://jf.test:8096/web/index.html#!/details?id=new");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toContain('Token="jf-key-12345678"');
    // cached: no second lookup
    await watchUrl(dune);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to one exact title and year match when ids are missing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(items([{ Id: "x", Name: "Dune", ProductionYear: 2021 }])));
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(await watchUrl(dune)).toContain("details?id=x");
  });

  it("finds an album by title even when the year on the copy differs", async () => {
    const fetchMock = vi.fn().mockResolvedValue(items([{ Id: "okc", Name: "OK Computer (Remastered)", ProductionYear: 2017 }]));
    vi.stubGlobal("fetch", fetchMock);
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(
      await watchUrl({ mediaType: "music", externalId: "b1392450-e666-3926-a536-22c65f834433", title: "OK Computer", year: "1997" }),
    ).toContain("details?id=okc");
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("includeItemTypes")).toBe("MusicAlbum");
  });

  it("looks for books and audiobooks, by title", async () => {
    const fetchMock = vi.fn().mockResolvedValue(items([{ Id: "bk", Name: "Dune", ProductionYear: 2005 }]));
    vi.stubGlobal("fetch", fetchMock);
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(await watchUrl({ mediaType: "book", externalId: "OL893415W", title: "Dune", year: "1965" })).toContain("details?id=bk");
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("includeItemTypes")).toBe("Book,AudioBook");
  });

  it("still needs the year to match for a movie, and gives up when two items match", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(items([{ Id: "x", Name: "Dune", ProductionYear: 1984 }])));
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(await watchUrl(dune)).toContain("search.html");
    (await import("@/lib/cache")).jellyfinItemCache.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(items([{ Id: "a", Name: "Greatest Hits" }, { Id: "b", Name: "Greatest Hits" }])),
    );
    expect(await watchUrl({ mediaType: "music", externalId: "rg", title: "Greatest Hits", year: null })).toContain("search.html");
  });

  it("uses a Jellyfin search without an API key, when nothing matches, or when Jellyfin is down", async () => {
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    const search = "http://jf.test:8096/web/index.html#!/search.html?query=Dune";

    delete process.env.JELLYFIN_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await watchUrl(dune)).toBe(search);
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.JELLYFIN_API_KEY = "jf-key-12345678";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(items([{ Id: "y", Name: "Dune Part Two", ProviderIds: { Tmdb: "693134" } }])));
    expect(await watchUrl(dune)).toBe(search);

    (await import("@/lib/cache")).jellyfinItemCache.clear();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect(await watchUrl(dune)).toBe(search);
  });
});

describe("GET /api/watch/[id]", () => {
  it("redirects the owner and an admin, and hides other people's requests", async () => {
    vi.resetModules();
    const findUnique = vi.fn().mockResolvedValue({ userId: "u1", ...dune });
    vi.doMock("@/lib/db", () => ({ prisma: { request: { findUnique } } }));
    const auth = vi.fn();
    vi.doMock("@/lib/auth/config", () => ({ auth }));
    vi.doMock("@/lib/arr/jellyfin", () => ({ watchUrl: vi.fn().mockResolvedValue("http://jf.test/x") }));
    const { GET } = await import("@/app/api/watch/[id]/route");
    const call = () => GET(new Request("http://l/api/watch/r1"), { params: Promise.resolve({ id: "r1" }) });

    auth.mockResolvedValue({ user: { id: "u1", role: "user" } });
    let res = await call();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://jf.test/x");

    auth.mockResolvedValue({ user: { id: "a1", role: "admin" } });
    expect((await call()).status).toBe(302);

    auth.mockResolvedValue({ user: { id: "u2", role: "user" } });
    expect((await call()).status).toBe(404);

    auth.mockResolvedValue(null);
    res = await call();
    expect(res.status).toBe(401);
    vi.doUnmock("@/lib/db");
    vi.doUnmock("@/lib/auth/config");
    vi.doUnmock("@/lib/arr/jellyfin");
  });

  // Anime is often matched through TheTVDB, so the Jellyfin series has no TMDB id.
  const fma = {
    mediaType: "tv",
    externalId: "31911",
    title: "Fullmetal Alchemist: Brotherhood",
    year: "2009",
  };

  it("matches a show by TheTVDB id from Sonarr when Jellyfin has no TMDB id", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        items([
          { Id: "fma03", Name: "Fullmetal Alchemist", ProductionYear: 2003, ProviderIds: { Tvdb: "75579" } },
          { Id: "fmab", Name: "Fullmetal Alchemist: Brotherhood", ProductionYear: 2010, ProviderIds: { Tvdb: "85249" } },
        ]),
      ),
    );
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    // Year differs (TMDB 2009, Jellyfin 2010), so title + year alone wouldn't match.
    expect(await watchUrl(fma)).toContain("search.html");
    (await import("@/lib/cache")).jellyfinItemCache.clear();
    expect(await watchUrl({ ...fma, alt: { tvdbId: "85249" } })).toContain("details?id=fmab");
  });

  it("matches by Sonarr's folder name when the item has no ids at all", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        items([{ Id: "fmab", Name: "Hagane no Renkinjutsushi", Path: "/data/tv/Fullmetal Alchemist - Brotherhood (2009)" }]),
      ),
    );
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(
      await watchUrl({ ...fma, alt: { path: "/tv/Fullmetal Alchemist - Brotherhood (2009)/" } }),
    ).toContain("details?id=fmab");
  });

  it("searches again under Sonarr's title when the first search finds nothing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(items([]))
      .mockResolvedValueOnce(items([{ Id: "fmab", Name: "Fullmetal Alchemist Brotherhood", ProductionYear: 2009 }]));
    vi.stubGlobal("fetch", fetchMock);
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(await watchUrl({ ...fma, title: "鋼の錬金術師", alt: { title: "Fullmetal Alchemist Brotherhood" } })).toContain(
      "details?id=fmab",
    );
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("searchTerm")).toBe("Fullmetal Alchemist Brotherhood");
  });

  it("matches a movie by its IMDb id from Radarr", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(items([{ Id: "d", Name: "Dune: Part One", ProductionYear: 2021, ProviderIds: { Imdb: "tt1160419" } }])),
    );
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    expect(await watchUrl({ ...dune, alt: { imdbId: "tt1160419" } })).toContain("details?id=d");
  });
});
