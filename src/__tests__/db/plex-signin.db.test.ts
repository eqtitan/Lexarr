/**
 * Plex sign-in rules against a real SQLite DB (src/lib/auth/plex.ts and
 * plex-signin.ts). plex.tv is faked at fetch():
 *
 * - "claim": no server connected. The person setting Lexarr up (first
 *   user, or an admin) signs in with Plex and their own servers are saved.
 * - "on": only accounts that own or were shared a connected server.
 * - "off": AUTH_PLEX_ENABLED=false, or an admin exists and never connected Plex.
 */
import { useTestDb, testPrisma } from "../helpers/test-db";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { allowedPlexServers, hasPlexServerAccess, ownedPlexServers, plexMode } from "@/lib/auth/plex";
import { authorizePlex } from "@/lib/auth/plex-signin";
import { getPlexServers, setPlexServers } from "@/lib/settings";

useTestDb();

const saved = { ...process.env };

/** Fake plex.tv: who the token belongs to, and which servers it can reach. */
function plexTv(account: { id: number; title: string }, resources: unknown, resourcesOk = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("/api/v2/user")) return { ok: true, json: async () => account };
      if (String(url).includes("/api/v2/resources")) {
        return { ok: resourcesOk, status: resourcesOk ? 200 : 503, json: async () => resources };
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
}

const MY_SERVER = { clientIdentifier: "srv-mine", name: "Home", provides: "server", owned: true };
const SHARED_MINE = { ...MY_SERVER, owned: false };
const OTHER_SERVER = { clientIdentifier: "srv-other", name: "Elsewhere", provides: "server", owned: true };
const A_PLAYER = { clientIdentifier: "phone-1", name: "Phone", provides: "client,player", owned: true };

beforeEach(() => {
  delete process.env.AUTH_PLEX_ENABLED;
  delete process.env.PLEX_SERVER_ID;
});
afterEach(() => {
  process.env = { ...saved };
  vi.unstubAllGlobals();
});

describe("plexMode", () => {
  it("is 'claim' on a fresh install, so the installer can use their own Plex", async () => {
    expect(await plexMode()).toBe("claim");
  });

  it("is 'off' once an admin exists and no server was connected", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "admin", role: "admin" } });
    expect(await plexMode()).toBe("off");
  });

  it("stays 'claim' for existing installs with AUTH_PLEX_ENABLED=true until a server is connected", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "admin", role: "admin" } });
    process.env.AUTH_PLEX_ENABLED = "true";
    expect(await plexMode()).toBe("claim");
  });

  it("is 'on' with a connected server, and 'off' when AUTH_PLEX_ENABLED=false", async () => {
    await setPlexServers([{ id: "srv-mine", name: "Home" }]);
    expect(await plexMode()).toBe("on");
    process.env.AUTH_PLEX_ENABLED = "false";
    expect(await plexMode()).toBe("off");
  });

  it("PLEX_SERVER_ID overrides the saved servers", async () => {
    await setPlexServers([{ id: "srv-mine", name: "Home" }]);
    process.env.PLEX_SERVER_ID = "a, b";
    expect((await allowedPlexServers()).map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("plex.tv resources", () => {
  it("lists only the Plex Media Servers an account owns", async () => {
    plexTv({ id: 1, title: "me" }, [MY_SERVER, OTHER_SERVER, A_PLAYER, { ...SHARED_MINE, clientIdentifier: "x" }]);
    expect(await ownedPlexServers("tok")).toEqual([
      { id: "srv-mine", name: "Home" },
      { id: "srv-other", name: "Elsewhere" },
    ]);
  });

  it("counts shared servers as access", async () => {
    plexTv({ id: 1, title: "friend" }, [SHARED_MINE]);
    expect(await hasPlexServerAccess("tok", ["srv-mine"])).toBe(true);
    expect(await hasPlexServerAccess("tok", ["srv-other"])).toBe(false);
    expect(await hasPlexServerAccess("tok", [])).toBe(false);
  });

  it("throws when plex.tv fails or answers oddly", async () => {
    plexTv({ id: 1, title: "x" }, null, false);
    await expect(hasPlexServerAccess("tok", ["srv-mine"])).rejects.toThrow(/503/);
    plexTv({ id: 1, title: "x" }, { error: "nope" });
    await expect(ownedPlexServers("tok")).rejects.toThrow();
  });
});

describe("authorizePlex", () => {
  it("first sign-in on a fresh install: becomes admin and connects their server", async () => {
    plexTv({ id: 10, title: "owner" }, [MY_SERVER, A_PLAYER]);
    const user = await authorizePlex("tok");
    expect(user).toMatchObject({ name: "owner", role: "admin", plexId: "10" });
    expect(await getPlexServers()).toEqual([{ id: "srv-mine", name: "Home" }]);
    expect(await plexMode()).toBe("on");
  });

  it("refuses a first sign-in whose Plex account owns no server (nothing to connect)", async () => {
    plexTv({ id: 11, title: "no-server" }, [SHARED_MINE]);
    expect(await authorizePlex("tok")).toBeNull();
    const prisma = await testPrisma();
    expect(await prisma.user.count()).toBe(0);
  });

  it("then lets in people the server is shared with, and nobody else", async () => {
    await setPlexServers([{ id: "srv-mine", name: "Home" }]);
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "owner", role: "admin" } });

    plexTv({ id: 20, title: "friend" }, [SHARED_MINE]);
    expect(await authorizePlex("tok")).toMatchObject({ name: "friend", role: "user" });

    plexTv({ id: 21, title: "stranger" }, [OTHER_SERVER]);
    expect(await authorizePlex("tok")).toBeNull();
    expect(await prisma.user.findUnique({ where: { plexId: "21" } })).toBeNull();
  });

  it("refuses when plex.tv can't confirm access", async () => {
    await setPlexServers([{ id: "srv-mine", name: "Home" }]);
    plexTv({ id: 20, title: "friend" }, null, false);
    await expect(authorizePlex("tok")).rejects.toThrow();
  });

  it("claim mode on an existing install: a Plex-linked admin connects; others are refused and not created", async () => {
    process.env.AUTH_PLEX_ENABLED = "true";
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "owner", role: "admin", plexId: "10" } });

    plexTv({ id: 30, title: "early-friend" }, [SHARED_MINE]);
    expect(await authorizePlex("tok")).toBeNull();
    expect(await prisma.user.findUnique({ where: { plexId: "30" } })).toBeNull();

    plexTv({ id: 10, title: "owner" }, [MY_SERVER]);
    expect(await authorizePlex("tok")).toMatchObject({ role: "admin" });
    expect(await getPlexServers()).toEqual([{ id: "srv-mine", name: "Home" }]);
  });

  it("does nothing when Plex is off", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "admin", role: "admin" } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await authorizePlex("tok")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
