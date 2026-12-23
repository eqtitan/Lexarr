/**
 * Linking a Jellyfin login to an existing Lexarr account
 * (services/jellyfin-link.ts), and Jellyfin sign-in landing in that
 * account afterwards, against a real migrated SQLite DB.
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
const logAudit = vi.fn();
vi.mock("@/lib/audit", () => ({ logAudit: (...a: unknown[]) => logAudit(...a) }));

let prisma: PrismaClient;
let svc: typeof import("@/lib/services/jellyfin-link");
let seq = 0;

/** A Jellyfin that knows one user and their password. */
function jellyfinKnows(user: { Id: string; Name: string }, password = "right-pw") {
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.Username !== user.Name || body.Pw !== password) return new Response("", { status: 401 });
    return new Response(JSON.stringify({ User: user, AccessToken: "t" }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const jellyfinSignIn = (username: string, password: string) =>
  providers.find((p) => p.id === "jellyfin")!.authorize({ username, password });

beforeAll(async () => {
  prisma = await testPrisma();
  await import("@/lib/auth/config");
  svc = await import("@/lib/services/jellyfin-link");
});
beforeEach(() => {
  vi.clearAllMocks();
  process.env.JELLYFIN_URL = "http://jf.test:8096";
  delete process.env.AUTH_JELLYFIN_ENABLED;
});
afterEach(() => vi.unstubAllGlobals());

const lexarrUser = (name = `admin${seq++}`) =>
  prisma.user.create({ data: { name, role: "admin", password: "bcrypt-hash" } });

describe("linking Jellyfin to an existing account", () => {
  it("links with the Jellyfin password, and Jellyfin sign-in then opens that account, name kept", async () => {
    const me = await lexarrUser("SansMortem");
    const jfId = `jf-${seq++}`;
    jellyfinKnows({ Id: jfId, Name: "sans" });

    expect(await svc.linkJellyfin(me.id, "sans", "right-pw")).toEqual({ ok: true });
    expect(await prisma.user.findUnique({ where: { id: me.id } })).toMatchObject({ jellyfinId: jfId });
    expect(logAudit).toHaveBeenCalledWith(me.id, "link_jellyfin", { type: "user", id: me.id });

    const signedIn = await jellyfinSignIn("sans", "right-pw");
    expect(signedIn).toMatchObject({ id: me.id, name: "SansMortem" });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
    expect(after).toMatchObject({ name: "SansMortem", role: "admin" });
  });

  it("refuses a wrong Jellyfin password, and links nothing", async () => {
    const me = await lexarrUser();
    jellyfinKnows({ Id: `jf-${seq++}`, Name: "bob" });
    expect(await svc.linkJellyfin(me.id, "bob", "wrong")).toMatchObject({ ok: false, status: 400 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).jellyfinId).toBeNull();
  });

  it("never links because the names match", async () => {
    const me = await lexarrUser("carol");
    jellyfinKnows({ Id: `jf-${seq++}`, Name: "carol" });
    // Signing in with Jellyfin as "carol" makes a separate account; it doesn't open this one.
    const other = await jellyfinSignIn("carol", "right-pw");
    expect(other!.id).not.toBe(me.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).jellyfinId).toBeNull();
  });

  it("refuses a Jellyfin login that already has its own Lexarr account", async () => {
    const jfId = `jf-${seq++}`;
    const theirs = await prisma.user.create({ data: { name: `dave${seq++}`, jellyfinId: jfId } });
    const me = await lexarrUser();
    jellyfinKnows({ Id: jfId, Name: "dave" });
    const r = await svc.linkJellyfin(me.id, "dave", "right-pw");
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: theirs.id } })).jellyfinId).toBe(jfId);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).jellyfinId).toBeNull();
  });

  it("refuses when this account is already linked, without asking Jellyfin", async () => {
    const me = await prisma.user.create({ data: { name: `e${seq++}`, password: "h", jellyfinId: `jf-${seq++}` } });
    const fetchMock = jellyfinKnows({ Id: "x", Name: "e" });
    expect(await svc.linkJellyfin(me.id, "e", "right-pw")).toMatchObject({ ok: false, status: 409 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("locks out after repeated wrong passwords, as sign-in does", async () => {
    const me = await lexarrUser();
    const name = `frank${seq++}`;
    jellyfinKnows({ Id: `jf-${seq++}`, Name: name });
    let last;
    for (let i = 0; i < 21; i++) last = await svc.linkJellyfin(me.id, name, "wrong");
    expect(last).toMatchObject({ ok: false, status: 429 });
  });

  it("is refused when Jellyfin sign-in is turned off", async () => {
    process.env.AUTH_JELLYFIN_ENABLED = "false";
    const me = await lexarrUser();
    const fetchMock = jellyfinKnows({ Id: "x", Name: "g" });
    expect(await svc.linkJellyfin(me.id, "g", "right-pw")).toMatchObject({ ok: false, status: 404 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("unlinks only an account that has a Lexarr password", async () => {
    const withPw = await prisma.user.create({ data: { name: `h${seq++}`, password: "h", jellyfinId: `jf-${seq++}` } });
    const jfOnly = await prisma.user.create({ data: { name: `i${seq++}`, jellyfinId: `jf-${seq++}` } });
    expect(await svc.unlinkJellyfin(withPw.id)).toEqual({ ok: true });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: withPw.id } })).jellyfinId).toBeNull();
    expect(await svc.unlinkJellyfin(jfOnly.id)).toMatchObject({ ok: false, status: 409 });
  });
});
