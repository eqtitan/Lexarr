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
});
