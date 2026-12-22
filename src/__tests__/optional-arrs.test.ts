/**
 * Radarr, Sonarr and Lidarr are each optional (src/lib/arr/configured.ts),
 * and each can live at its own address (RADARR_URL etc., src/lib/arr/urls.ts).
 * Installs that set all three keys and only ARR_HOST behave exactly as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { arrConfigured, availableMediaTypes, mediaTypeAvailable, ArrNotConfiguredError } from "@/lib/arr/configured";
import { serviceUrls } from "@/lib/arr/urls";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  vi.unstubAllGlobals();
});

describe("which *arr apps this install uses", () => {
  it("all three by default (every install before this change)", () => {
    expect(availableMediaTypes()).toEqual(["movie", "tv", "music", "book"]);
  });

  it("only the ones with an API key; books keep their own rules", () => {
    delete process.env.SONARR_API_KEY;
    process.env.LIDARR_API_KEY = "  ";
    expect(arrConfigured("radarr")).toBe(true);
    expect(arrConfigured("sonarr")).toBe(false);
    expect(arrConfigured("lidarr")).toBe(false);
    expect(mediaTypeAvailable("tv")).toBe(false);
    expect(availableMediaTypes()).toEqual(["movie", "book"]);
  });

  it("needs an address too: its own, or the server address", () => {
    delete process.env.ARR_HOST;
    expect(arrConfigured("radarr")).toBe(false);
    process.env.RADARR_URL = "http://radarr:7878";
    expect(arrConfigured("radarr")).toBe(true);
    expect(arrConfigured("sonarr")).toBe(false);
  });

  it("offers movies and TV only with a TMDB key", () => {
    delete process.env.TMDB_API_KEY;
    expect(availableMediaTypes()).toEqual(["music", "book"]);
  });

  it("counts keys and addresses saved in the app (a browser-only setup)", async () => {
    const { setSavedAppSettings } = await import("@/lib/env");
    for (const k of ["ARR_HOST", "TMDB_API_KEY", "RADARR_API_KEY", "SONARR_API_KEY", "LIDARR_API_KEY"]) delete process.env[k];
    expect(availableMediaTypes()).toEqual(["book"]);
    setSavedAppSettings({ ARR_HOST: "http://saved", TMDB_API_KEY: "t", RADARR_API_KEY: "r" });
    try {
      expect(availableMediaTypes()).toEqual(["movie", "book"]);
      expect(serviceUrls.radarr()).toBe("http://saved:7878");
    } finally {
      setSavedAppSettings({});
    }
  });

  it("never calls an app without a key", async () => {
    delete process.env.RADARR_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const radarr = await import("@/lib/arr/radarr");
    await expect(radarr.health()).rejects.toBeInstanceOf(ArrNotConfiguredError);
    await expect(radarr.health()).rejects.toThrow(/Radarr isn't set up/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("per-app addresses", () => {
  beforeEach(() => {
    process.env.ARR_HOST = "http://10.0.0.5/";
    for (const k of ["RADARR_URL", "SONARR_URL", "LIDARR_URL", "PROWLARR_URL", "LAZYLIBRARIAN_URL", "LAZYLIBRARIAN_PORT"]) delete process.env[k];
  });

  it("default to ARR_HOST at the standard ports", () => {
    expect(serviceUrls.radarr()).toBe("http://10.0.0.5:7878");
    expect(serviceUrls.sonarr()).toBe("http://10.0.0.5:8989");
    expect(serviceUrls.lidarr()).toBe("http://10.0.0.5:8686");
    expect(serviceUrls.prowlarr()).toBe("http://10.0.0.5:9696");
    expect(serviceUrls.lazylibrarian()).toBe("http://10.0.0.5:5299");
  });

  it("use the app's own URL when set (Docker name, other port, path behind a proxy)", () => {
    process.env.RADARR_URL = "http://radarr:7878/";
    process.env.SONARR_URL = "https://media.lan/sonarr";
    process.env.LAZYLIBRARIAN_URL = "http://books:5300";
    expect(serviceUrls.radarr()).toBe("http://radarr:7878");
    expect(serviceUrls.sonarr()).toBe("https://media.lan/sonarr");
    expect(serviceUrls.lidarr()).toBe("http://10.0.0.5:8686");
    expect(serviceUrls.lazylibrarian()).toBe("http://books:5300");
  });

  it("are what the API clients call", async () => {
    process.env.RADARR_URL = "http://radarr:7878";
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => [], text: async () => "[]" }));
    vi.stubGlobal("fetch", fetchMock);
    const radarr = await import("@/lib/arr/radarr");
    await radarr.health().catch(() => undefined);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("http://radarr:7878/api/v3/health");
  });
});
