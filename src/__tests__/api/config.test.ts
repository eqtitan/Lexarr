/**
 * Route-level tests for /api/config (M3 coverage push).
 * Public, unauthenticated feature-flag endpoint — no mocks needed beyond
 * process.env, which the route reads directly.
 */
import { useTestDb, testPrisma } from "../helpers/test-db";
import { describe, it, expect, beforeEach, afterAll } from "vitest";

useTestDb();

describe("GET /api/config", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.JELLYFIN_URL;
    delete process.env.AUTH_PLEX_ENABLED;
    delete process.env.AUTH_JELLYFIN_ENABLED;
    delete process.env.UNRAID_BASE_URL;
    process.env.SONARR_API_KEY = "s";
    process.env.LIDARR_API_KEY = "l";
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("returns nulls/defaults when nothing is configured", async () => {
    const { GET } = await import("@/app/api/config/route");
    const res = await GET();
    const json = await (res as Response).json();
    expect(json.jellyfinUrl).toBeNull();
    expect(json.plexEnabled).toBe(false);
    expect(json.jellyfinEnabled).toBe(true);
    expect(json.unraidBaseUrl).toBeNull();
  });

  it("lists the media types this install takes requests for", async () => {
    const { GET } = await import("@/app/api/config/route");
    expect((await ((await GET()) as Response).json()).mediaTypes).toEqual(["movie", "tv", "music", "book"]);
    delete process.env.SONARR_API_KEY;
    delete process.env.LIDARR_API_KEY;
    expect((await ((await GET()) as Response).json()).mediaTypes).toEqual(["movie", "book"]);
  });

  it("says whether any account signs in with Jellyfin yet (the login page opens on Lexarr until one does)", async () => {
    const prisma = await testPrisma();
    const { GET } = await import("@/app/api/config/route");
    await prisma.user.updateMany({ data: { jellyfinId: null } });
    expect((await ((await GET()) as Response).json()).jellyfinInUse).toBe(false);
    const u = await prisma.user.create({ data: { name: "jf-config-test", jellyfinId: "jf-config" } });
    expect((await ((await GET()) as Response).json()).jellyfinInUse).toBe(true);
    await prisma.user.delete({ where: { id: u.id } });
  });

  it("reflects JELLYFIN_URL and unraidBaseUrl when set", async () => {
    process.env.JELLYFIN_URL = "http://jellyfin.local:8096";
    process.env.UNRAID_BASE_URL = "http://unraid.local";
    const { GET } = await import("@/app/api/config/route");
    const res = await GET();
    const json = await (res as Response).json();
    expect(json.jellyfinUrl).toBe("http://jellyfin.local:8096");
    expect(json.unraidBaseUrl).toBe("http://unraid.local");
  });

  it("enables plex when AUTH_PLEX_ENABLED=true", async () => {
    process.env.AUTH_PLEX_ENABLED = "true";
    const { GET } = await import("@/app/api/config/route");
    const res = await GET();
    const json = await (res as Response).json();
    expect(json.plexEnabled).toBe(true);
  });

  it("disables jellyfin only when AUTH_JELLYFIN_ENABLED=false", async () => {
    process.env.AUTH_JELLYFIN_ENABLED = "false";
    const { GET } = await import("@/app/api/config/route");
    const res = await GET();
    const json = await (res as Response).json();
    expect(json.jellyfinEnabled).toBe(false);
  });

  it("registration: open before the first admin, closed after, open again with REGISTRATION_OPEN", async () => {
    delete process.env.REGISTRATION_OPEN;
    const { GET } = await import("@/app/api/config/route");
    const open = async () => ((await (await GET()).json()) as { registrationOpen: boolean }).registrationOpen;

    expect(await open()).toBe(true);
    await (await testPrisma()).user.create({ data: { name: "first-admin", role: "admin" } });
    expect(await open()).toBe(false);
    process.env.REGISTRATION_OPEN = "true";
    expect(await open()).toBe(true);
  });
});
