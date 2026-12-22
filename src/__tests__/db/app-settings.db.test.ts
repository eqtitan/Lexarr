/**
 * App addresses and API keys saved in Lexarr (src/lib/app-settings.ts),
 * against a real SQLite DB: .env wins, keys are encrypted at rest and never
 * shown, bad values are refused, and a changed NEXTAUTH_SECRET is handled.
 */
import { useTestDb, testPrisma } from "../helpers/test-db";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { appSettingsView, loadAppSettings, saveAppSettings } from "@/lib/app-settings";
import { env, setSavedAppSettings } from "@/lib/env";

useTestDb();

const KEY = "0123456789abcdef0123456789abcdef";
const saved = new Map<string, string | undefined>();
const unset = (...names: string[]) => {
  for (const n of names) {
    saved.set(n, process.env[n]);
    delete process.env[n];
  }
};

beforeEach(() => {
  saved.clear();
  saved.set("NEXTAUTH_SECRET", process.env.NEXTAUTH_SECRET);
  process.env.NEXTAUTH_SECRET = "test-secret-for-app-settings";
  unset("RADARR_API_KEY", "RADARR_URL", "SONARR_URL");
});
afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setSavedAppSettings({});
});

describe("saving app settings", () => {
  it("saves an address and a key, and env() uses them straight away", async () => {
    const res = await saveAppSettings({ RADARR_URL: "http://radarr:7878/", RADARR_API_KEY: KEY });
    expect(res).toEqual({ ok: true, changed: ["RADARR_URL", "RADARR_API_KEY"] });
    expect(env().RADARR_URL).toBe("http://radarr:7878");
    expect(env().RADARR_API_KEY).toBe(KEY);
  });

  it("stores the key encrypted, and the view only shows its last 4 characters", async () => {
    await saveAppSettings({ RADARR_API_KEY: KEY });
    const prisma = await testPrisma();
    const row = await prisma.appSetting.findUnique({ where: { key: "apps.connections" } });
    expect(row?.value).not.toContain(KEY);
    const view = await appSettingsView();
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(view.find((v) => v.name === "RADARR_API_KEY")).toMatchObject({ source: "app", hint: "cdef" });
  });

  it("survives a restart: loading reads the saved values back", async () => {
    await saveAppSettings({ SONARR_URL: "http://sonarr:8989" });
    setSavedAppSettings({});
    expect(env().SONARR_URL).toBeUndefined();
    await loadAppSettings();
    expect(env().SONARR_URL).toBe("http://sonarr:8989");
  });

  it("refuses a field set in .env, and saves nothing from that request", async () => {
    process.env.SONARR_API_KEY = "from-env-key";
    const res = await saveAppSettings({ RADARR_URL: "http://radarr:7878", SONARR_API_KEY: KEY });
    expect(res.ok).toBe(false);
    expect(env().RADARR_URL).toBeUndefined();
    expect(env().SONARR_API_KEY).toBe("from-env-key");
    const view = await appSettingsView();
    expect(view.find((v) => v.name === "SONARR_API_KEY")).toMatchObject({ source: "env", hint: "-key" });
  });

  it("refuses bad addresses, bad keys and unknown names", async () => {
    const res = await saveAppSettings({ RADARR_URL: "radarr:7878", RADARR_API_KEY: "has spaces in it", NEXTAUTH_SECRET: "x" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(Object.keys(res.errors).sort()).toEqual(["NEXTAUTH_SECRET", "RADARR_API_KEY", "RADARR_URL"]);
  });

  it("clears a value with null", async () => {
    await saveAppSettings({ RADARR_URL: "http://radarr:7878" });
    await saveAppSettings({ RADARR_URL: null });
    expect(env().RADARR_URL).toBeUndefined();
    expect((await appSettingsView()).find((v) => v.name === "RADARR_URL")?.source).toBe("unset");
  });

  it("a changed NEXTAUTH_SECRET makes saved keys unreadable, not a crash", async () => {
    await saveAppSettings({ RADARR_API_KEY: KEY, RADARR_URL: "http://radarr:7878" });
    process.env.NEXTAUTH_SECRET = "a-different-secret";
    await loadAppSettings();
    expect(env().RADARR_API_KEY).toBeUndefined();
    expect(env().RADARR_URL).toBe("http://radarr:7878");
    expect((await appSettingsView()).find((v) => v.name === "RADARR_API_KEY")).toMatchObject({ unreadable: true });
  });
});
