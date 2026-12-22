/**
 * The "Test" button (src/lib/arr/test-connection.ts) and the admin routes
 * behind Your apps. fetch is stubbed: no network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/config", () => ({ auth: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/app-settings", () => ({
  appSettingsView: vi.fn(async () => [{ name: "RADARR_URL", source: "app", value: "http://r" }]),
  saveAppSettings: vi.fn(),
}));

import { testConnection } from "@/lib/arr/test-connection";

const admin = { user: { id: "a1", role: "admin" }, expires: "9999" };
const user = { user: { id: "u1", role: "user" }, expires: "9999" };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("testConnection", () => {
  it("calls the typed address with the typed key and reports the version", async () => {
    fetchMock.mockResolvedValue(json({ version: "5.2.0" }));
    const r = await testConnection("radarr", { url: "http://radarr:7878/", apiKey: "k" });
    expect(r).toEqual({ ok: true, message: "Connected to Radarr 5.2.0." });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://radarr:7878/api/v3/system/status");
    expect(init.headers["X-Api-Key"]).toBe("k");
  });

  it("falls back to the address and key in use now", async () => {
    fetchMock.mockResolvedValue(json({ version: "2.0" }));
    await testConnection("lidarr");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://arr.test:8686/api/v1/system/status");
    expect(init.headers["X-Api-Key"]).toBe("test-lidarr-key");
  });

  it("says plainly when the key is refused, the app can't be reached, or it isn't the app", async () => {
    fetchMock.mockResolvedValueOnce(json({}, 401));
    expect((await testConnection("sonarr", { apiKey: "bad" })).message).toBe("Sonarr answered, but refused the API key.");
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await testConnection("sonarr")).message).toMatch(/^Couldn't connect to http:\/\/arr.test:8989/);
    fetchMock.mockResolvedValueOnce(json({ hello: "world" }));
    expect((await testConnection("sonarr")).message).toMatch(/doesn't look like Sonarr/);
  });

  it("catches LazyLibrarian's 200-with-an-error for a wrong key, and never puts the key in the message", async () => {
    fetchMock.mockResolvedValue(json({ Success: false, Error: { Message: "Incorrect API key" } }));
    const r = await testConnection("lazylibrarian", { url: "http://ll:5299", apiKey: "secret-key-123" });
    expect(r.ok).toBe(false);
    expect(r.message).not.toContain("secret-key-123");
  });

  it("never sends the stored key to an address other than the one in use", async () => {
    const r = await testConnection("radarr", { url: "http://elsewhere.example:7878" });
    expect(r).toEqual({ ok: false, message: "Enter Radarr's API key to test a new address." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for a key before calling, and for an address when there is none", async () => {
    expect((await testConnection("prowlarr", { url: "http://p:9696" })).message).toBe("Enter Prowlarr's API key first.");
    expect((await testConnection("jellyfin", { url: "jellyfin" })).message).toMatch(/has no address yet/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("/api/admin/settings/apps routes", () => {
  it("are admin-only", async () => {
    const { auth } = await import("@/lib/auth/config");
    vi.mocked(auth).mockResolvedValue(user as never);
    const apps = await import("@/app/api/admin/settings/apps/route");
    const test = await import("@/app/api/admin/settings/apps/test/route");
    const put = new NextRequest("http://x/api/admin/settings/apps", { method: "PUT", body: JSON.stringify({ changes: {} }) });
    const post = new NextRequest("http://x/api/admin/settings/apps/test", { method: "POST", body: JSON.stringify({ app: "radarr" }) });
    expect((await apps.GET()).status).toBe(403);
    expect((await apps.PUT(put)).status).toBe(403);
    expect((await test.POST(post)).status).toBe(403);
  });

  it("PUT returns field errors with a 400 and audits only names on success", async () => {
    const { auth } = await import("@/lib/auth/config");
    vi.mocked(auth).mockResolvedValue(admin as never);
    const { saveAppSettings } = await import("@/lib/app-settings");
    const { logAudit } = await import("@/lib/audit");
    const { PUT } = await import("@/app/api/admin/settings/apps/route");
    const req = (changes: unknown) =>
      new NextRequest("http://x/api/admin/settings/apps", { method: "PUT", body: JSON.stringify({ changes }) });

    vi.mocked(saveAppSettings).mockResolvedValueOnce({ ok: false, errors: { RADARR_URL: "must start with http://" } });
    const bad = await PUT(req({ RADARR_URL: "radarr" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).fields).toEqual({ RADARR_URL: "must start with http://" });

    vi.mocked(saveAppSettings).mockResolvedValueOnce({ ok: true, changed: ["RADARR_API_KEY"] });
    const good = await PUT(req({ RADARR_API_KEY: "abcdefgh12345678" }));
    expect(good.status).toBe(200);
    expect(JSON.stringify(vi.mocked(logAudit).mock.calls)).not.toContain("abcdefgh12345678");
  });

  it("test route rejects an unknown app", async () => {
    const { auth } = await import("@/lib/auth/config");
    vi.mocked(auth).mockResolvedValue(admin as never);
    const { POST } = await import("@/app/api/admin/settings/apps/test/route");
    const res = await POST(new NextRequest("http://x/", { method: "POST", body: JSON.stringify({ app: "plex" }) }));
    expect(res.status).toBe(400);
  });
});
