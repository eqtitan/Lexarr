/**
 * Jellyfin sign-in creating and updating Lexarr accounts, against a real
 * migrated SQLite DB: a Jellyfin name another account already has, and
 * AUTH_JELLYFIN_ENABLED=false (which used to hide only the button).
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";

useTestDb();

type Authorize = (c: Record<string, unknown>) => Promise<{ id: string; name: string } | null>;
let providers: { id: string; authorize: Authorize }[] = [];
vi.mock("next-auth", () => ({
  default: (config: { providers: { id: string; authorize: Authorize }[] }) => {
    providers = config.providers;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
  CredentialsSignin: class extends Error {},
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (opts: unknown) => opts }));
vi.mock("@/lib/auth/plex", () => ({ getPlexUser: vi.fn(), isPlexEnabled: vi.fn() }));

let prisma: PrismaClient;
const jellyfin = () => providers.find((p) => p.id === "jellyfin")!;

function jellyfinSays(user: { Id: string; Name: string }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ User: user, AccessToken: "t" }), { status: 200 })),
  );
}
const signIn = (username = "alice") => jellyfin().authorize({ username, password: "pw" });

beforeAll(async () => {
  prisma = await testPrisma();
  await import("@/lib/auth/config");
});
beforeEach(() => {
  process.env.JELLYFIN_URL = "http://jf.test:8096";
  delete process.env.AUTH_JELLYFIN_ENABLED;
});
afterEach(() => vi.unstubAllGlobals());

describe("Jellyfin accounts", () => {
  it("signs in a Jellyfin user whose name a Lexarr account already has, as a separate account", async () => {
    const local = await prisma.user.create({ data: { name: "alice", role: "admin", password: "hash" } });
    jellyfinSays({ Id: "jf-alice", Name: "alice" });

    const user = await signIn();

    expect(user).not.toBeNull();
    expect(user!.id).not.toBe(local.id);
    expect(user!.name).toBe("alice (Jellyfin)");
    // The local account is untouched, and keeps its role.
    expect(await prisma.user.findUnique({ where: { id: local.id } })).toMatchObject({ name: "alice", role: "admin", jellyfinId: null });
  });

  it("finds a free name when the first choice is taken too", async () => {
    await prisma.user.create({ data: { name: "alice" } });
    await prisma.user.create({ data: { name: "alice (Jellyfin)" } });
    jellyfinSays({ Id: "jf-alice", Name: "alice" });
    expect((await signIn())!.name).toBe("alice (Jellyfin 2)");
  });

  it("signs the same Jellyfin user into the same account next time", async () => {
    await prisma.user.create({ data: { name: "alice" } });
    jellyfinSays({ Id: "jf-alice", Name: "alice" });
    const first = await signIn();
    const second = await signIn();
    expect(second!.id).toBe(first!.id);
    expect(second!.name).toBe("alice (Jellyfin)");
  });

  it("follows a rename in Jellyfin, unless the new name is someone else's", async () => {
    await prisma.user.create({ data: { name: "carol" } });
    jellyfinSays({ Id: "jf-bob", Name: "bob" });
    const bob = await signIn("bob");
    jellyfinSays({ Id: "jf-bob", Name: "robert" });
    expect((await signIn("robert"))!.name).toBe("robert");
    jellyfinSays({ Id: "jf-bob", Name: "carol" });
    const again = await signIn("carol");
    expect(again!.id).toBe(bob!.id);
    expect(again!.name).toBe("robert");
  });

  it("refuses Jellyfin sign-in when AUTH_JELLYFIN_ENABLED=false, without asking Jellyfin", async () => {
    process.env.AUTH_JELLYFIN_ENABLED = "false";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await signIn()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.user.count()).toBe(0);
  });
});
