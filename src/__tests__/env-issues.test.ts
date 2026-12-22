import { describe, it, expect, beforeEach, afterAll, afterEach } from "vitest";
import { envIssues, startupIssues, env, setSavedAppSettings } from "@/lib/env";

const REQUIRED = {
  NEXTAUTH_SECRET: "s",
  ARR_HOST: "http://localhost",
  RADARR_API_KEY: "r",
  SONARR_API_KEY: "s",
  LIDARR_API_KEY: "l",
  TMDB_API_KEY: "t",
};

describe("envIssues", () => {
  const original = process.env;
  beforeEach(() => {
    process.env = { ...original, ...REQUIRED };
  });
  afterEach(() => setSavedAppSettings({}));
  afterAll(() => {
    process.env = original;
  });

  it("is empty when the config is usable", () => {
    expect(envIssues()).toEqual([]);
    expect(startupIssues()).toEqual([]);
  });

  it("names a missing variable, treats an empty one as missing, and says it can be saved in the app", () => {
    process.env.TMDB_API_KEY = "  ";
    expect(envIssues()).toEqual([{ name: "TMDB_API_KEY", problem: "missing", inApp: true }]);
  });

  it("needs only one of Radarr, Sonarr and Lidarr", () => {
    delete process.env.RADARR_API_KEY;
    delete process.env.SONARR_API_KEY;
    expect(envIssues()).toEqual([]);
  });

  it("names all three *arr keys when none is set, alongside other gaps", () => {
    delete process.env.RADARR_API_KEY;
    delete process.env.SONARR_API_KEY;
    process.env.LIDARR_API_KEY = "";
    delete process.env.TMDB_API_KEY;
    expect(envIssues()).toEqual(
      expect.arrayContaining([
        { name: "TMDB_API_KEY", problem: "missing", inApp: true },
        { name: "RADARR_API_KEY", problem: "missing", inApp: true },
        { name: "SONARR_API_KEY", problem: "missing", inApp: true },
        { name: "LIDARR_API_KEY", problem: "missing", inApp: true },
      ]),
    );
  });

  it("checks per-app addresses are URLs", () => {
    process.env.RADARR_URL = "radarr:7878";
    expect(envIssues()).toEqual([{ name: "RADARR_URL", problem: "invalid", inApp: true }]);
    process.env.RADARR_URL = "http://radarr:7878";
    expect(envIssues()).toEqual([]);
  });

  it("marks a malformed value invalid and never returns values", () => {
    process.env.ARR_HOST = "not-a-url";
    const issues = envIssues();
    expect(issues).toEqual([{ name: "ARR_HOST", problem: "invalid", inApp: true }]);
    expect(JSON.stringify(issues)).not.toContain("not-a-url");
  });
});

describe("startupIssues: what stops Lexarr starting", () => {
  const original = process.env;
  beforeEach(() => {
    process.env = { ...original, ...REQUIRED };
  });
  afterEach(() => setSavedAppSettings({}));
  afterAll(() => {
    process.env = original;
  });

  it("only NEXTAUTH_SECRET is needed: the apps can be added in the setup guide", () => {
    for (const k of Object.keys(REQUIRED)) if (k !== "NEXTAUTH_SECRET") delete process.env[k];
    expect(envIssues().length).toBeGreaterThan(0);
    expect(startupIssues()).toEqual([]);
    delete process.env.NEXTAUTH_SECRET;
    expect(startupIssues()).toEqual([{ name: "NEXTAUTH_SECRET", problem: "missing", inApp: false }]);
  });

  it("a malformed value in .env still stops it", () => {
    process.env.ARR_HOST = "not-a-url";
    expect(startupIssues()).toEqual([{ name: "ARR_HOST", problem: "invalid", inApp: true }]);
  });
});

describe("settings saved in the app", () => {
  const original = process.env;
  beforeEach(() => {
    process.env = { ...original, NEXTAUTH_SECRET: "s" };
    for (const k of Object.keys(REQUIRED)) if (k !== "NEXTAUTH_SECRET") delete process.env[k];
  });
  afterEach(() => setSavedAppSettings({}));
  afterAll(() => {
    process.env = original;
  });

  it("fill in what .env leaves out", () => {
    setSavedAppSettings({ ARR_HOST: "http://saved", TMDB_API_KEY: "saved-tmdb", RADARR_API_KEY: "saved-radarr" });
    expect(env().ARR_HOST).toBe("http://saved");
    expect(env().RADARR_API_KEY).toBe("saved-radarr");
    expect(envIssues()).toEqual([]);
  });

  it("never override a value in .env, so .env installs are unchanged", () => {
    process.env.RADARR_API_KEY = "from-env";
    process.env.ARR_HOST = "http://from-env";
    setSavedAppSettings({ ARR_HOST: "http://saved", RADARR_API_KEY: "saved-radarr" });
    expect(env().ARR_HOST).toBe("http://from-env");
    expect(env().RADARR_API_KEY).toBe("from-env");
  });

  it("only cover the app settings, never NEXTAUTH_SECRET or other variables", () => {
    setSavedAppSettings({ NEXTAUTH_SECRET: "x", REGISTRATION_OPEN: "true" } as never);
    expect(env().NEXTAUTH_SECRET).toBe("s");
    expect(env().REGISTRATION_OPEN).toBeUndefined();
  });
});
