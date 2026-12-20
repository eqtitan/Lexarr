/**
 * /api/admin/settings/plex: an admin connects their Plex server from the
 * setup guide or Admin → Settings, no .env edit. Real SQLite, plex.tv faked.
 */
import { useTestDb } from "../helpers/test-db";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

let session: { user: { id: string; role: string } } | null = null;
vi.mock("@/lib/auth/config", () => ({ auth: vi.fn(async () => session) }));

useTestDb();

const saved = { ...process.env };

function put(body: unknown): NextRequest {
  return { json: async () => body } as unknown as NextRequest;
}

function plexResources(resources: unknown, ok = true) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => resources })));
}

beforeEach(() => {
  session = { user: { id: "admin-1", role: "admin" } };
  delete process.env.PLEX_SERVER_ID;
  delete process.env.AUTH_PLEX_ENABLED;
});
afterEach(() => {
  process.env = { ...saved };
  vi.unstubAllGlobals();
});

describe("/api/admin/settings/plex", () => {
  it("is admin-only", async () => {
    session = { user: { id: "u", role: "user" } };
    const route = await import("@/app/api/admin/settings/plex/route");
    expect((await route.GET()).status).toBe(403);
    expect((await route.PUT(put({ plexToken: "t" }))).status).toBe(403);
    expect((await route.DELETE()).status).toBe(403);
  });

  it("connects the servers the admin's Plex account owns, then disconnects", async () => {
    plexResources([
      { clientIdentifier: "srv-1", name: "Home", provides: "server", owned: true },
      { clientIdentifier: "srv-friend", name: "Friend's", provides: "server", owned: false },
    ]);
    const route = await import("@/app/api/admin/settings/plex/route");
    const res = await route.PUT(put({ plexToken: "tok" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: "on", servers: [{ id: "srv-1", name: "Home" }], lockedByEnv: false });

    const off = await (await route.DELETE()).json();
    expect(off.servers).toEqual([]);
  });

  it("refuses a Plex account that owns no server", async () => {
    plexResources([{ clientIdentifier: "srv-friend", provides: "server", owned: false }]);
    const route = await import("@/app/api/admin/settings/plex/route");
    expect((await route.PUT(put({ plexToken: "tok" }))).status).toBe(400);
  });

  it("answers 502 when plex.tv is down, and 400 without a token", async () => {
    plexResources(null, false);
    const route = await import("@/app/api/admin/settings/plex/route");
    expect((await route.PUT(put({ plexToken: "tok" }))).status).toBe(502);
    expect((await route.PUT(put({}))).status).toBe(400);
  });

  it("reports PLEX_SERVER_ID as a lock", async () => {
    process.env.PLEX_SERVER_ID = "env-srv";
    const route = await import("@/app/api/admin/settings/plex/route");
    expect(await (await route.GET()).json()).toMatchObject({ lockedByEnv: true, servers: [{ id: "env-srv" }] });
  });
});
