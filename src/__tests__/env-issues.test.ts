import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { envIssues } from "@/lib/env";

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
  afterAll(() => {
    process.env = original;
  });

  it("is empty when the config is usable", () => {
    expect(envIssues()).toEqual([]);
  });

  it("names a missing variable, and treats an empty one as missing", () => {
    process.env.TMDB_API_KEY = "  ";
    expect(envIssues()).toEqual([{ name: "TMDB_API_KEY", problem: "missing" }]);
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
        { name: "TMDB_API_KEY", problem: "missing" },
        { name: "RADARR_API_KEY", problem: "missing" },
        { name: "SONARR_API_KEY", problem: "missing" },
        { name: "LIDARR_API_KEY", problem: "missing" },
      ]),
    );
  });

  it("checks per-app addresses are URLs", () => {
    process.env.RADARR_URL = "radarr:7878";
    expect(envIssues()).toEqual([{ name: "RADARR_URL", problem: "invalid" }]);
    process.env.RADARR_URL = "http://radarr:7878";
    expect(envIssues()).toEqual([]);
  });

  it("marks a malformed value invalid and never returns values", () => {
    process.env.ARR_HOST = "not-a-url";
    const issues = envIssues();
    expect(issues).toEqual([{ name: "ARR_HOST", problem: "invalid" }]);
    expect(JSON.stringify(issues)).not.toContain("not-a-url");
  });
});
