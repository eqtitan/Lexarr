/**
 * Every Lexarr call to Jellyfin against a fake that behaves like Jellyfin
 * 12, which removed the legacy X-Emby-Authorization / X-Emby-Token headers
 * and the api_key parameter and answers a request using them with HTTP 400.
 * Before this, sign-in sent X-Emby-Authorization, so on a 12.x server a
 * correct password read as "Invalid Jellyfin credentials" (found live on
 * 12.4), and Watch lookups fell back to a search.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const KEY = "jf-key-12345678";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Parses `Authorization: MediaBrowser k="v", ...` the way Jellyfin does. */
function parseMediaBrowser(h: string | undefined): Record<string, string> | null {
  const m = h?.match(/^MediaBrowser\s+(.*)$/);
  if (!m) return null;
  const out: Record<string, string> = {};
  for (const part of m[1].split(",")) {
    const kv = part.trim().match(/^([A-Za-z]+)="(.*)"$/);
    if (kv) out[kv[1]] = decodeURIComponent(kv[2]);
  }
  return out;
}

/** A Jellyfin 12 server: user bob / right-pw, API key KEY. */
function jellyfin12(url: string, init: RequestInit = {}): Response {
  const headers = Object.fromEntries(
    Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const u = new URL(url);
  if (headers["x-emby-authorization"] || headers["x-emby-token"] || headers["x-mediabrowser-token"] || u.searchParams.has("api_key")) {
    return json({ title: "Bad Request" }, 400);
  }
  const auth = parseMediaBrowser(headers.authorization);
  if (u.pathname === "/System/Info/Public") return json({ Version: "12.4.0" });
  if (u.pathname === "/Users/AuthenticateByName") {
    if (!auth?.Client || !auth.Device || !auth.DeviceId || !auth.Version) return json({ title: "Bad Request" }, 400);
    const body = JSON.parse(String(init.body));
    if (body.Username !== "bob" || body.Pw !== "right-pw") return new Response("", { status: 401 });
    return json({ User: { Id: "u1", Name: "bob" }, AccessToken: "t1" });
  }
  if (auth?.Token !== KEY) return new Response("", { status: 401 });
  if (u.pathname === "/System/Info") return json({ Version: "12.4.0", ServerName: "tower" });
  if (u.pathname === "/Items") {
    return json({ Items: [{ Id: "dune21", Name: "Dune", ProductionYear: 2021, ProviderIds: { Tmdb: "438631" } }] });
  }
  return new Response("", { status: 404 });
}

beforeEach(async () => {
  process.env.JELLYFIN_URL = "http://jf.test:8096";
  process.env.JELLYFIN_API_KEY = KEY;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => jellyfin12(url, init)));
  (await import("@/lib/cache")).jellyfinItemCache.clear();
  (await import("@/lib/arr/circuit-breaker"))._resetAllBreakers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.JELLYFIN_API_KEY;
});

describe("against Jellyfin 12", () => {
  it("signs in with the right password", async () => {
    const { authenticateJellyfin } = await import("@/lib/auth/jellyfin");
    expect(await authenticateJellyfin("bob", "right-pw")).toMatchObject({ jellyfinId: "u1", name: "bob" });
  });

  it("still calls a wrong password a wrong password", async () => {
    const { authenticateJellyfin } = await import("@/lib/auth/jellyfin");
    expect(await authenticateJellyfin("bob", "nope")).toBeNull();
  });

  it("finds the title for Watch with the API key", async () => {
    const { watchUrl } = await import("@/lib/arr/jellyfin");
    const url = await watchUrl({ mediaType: "movie", externalId: "438631", title: "Dune", year: "2021" });
    expect(url).toBe("http://jf.test:8096/web/index.html#!/details?id=dune21");
  });

  it("passes the connection test with the API key", async () => {
    const { testConnection } = await import("@/lib/arr/test-connection");
    expect((await testConnection("jellyfin")).ok).toBe(true);
  });
});

describe("a sign-in Jellyfin turns down", () => {
  it("is not reported as a wrong password", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ title: "Bad Request" }, 400)));
    const { authenticateJellyfin, JellyfinRejectedError } = await import("@/lib/auth/jellyfin");
    await expect(authenticateJellyfin("bob", "right-pw")).rejects.toBeInstanceOf(JellyfinRejectedError);
  });
});
