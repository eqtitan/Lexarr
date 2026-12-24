/**
 * Lexarr password sign-in and session checks (lib/auth/config.ts), against
 * a real migrated SQLite DB: name or email, wrong passwords, the lockout,
 * Jellyfin-only accounts, and sessions ending when an account is deleted
 * or its sessionVersion is bumped (password reset, role change).
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, vi, beforeAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

useTestDb();

type Authorize = (c: Record<string, unknown>) => Promise<{ id: string; name: string; sessionVersion?: number } | null>;
type Token = Record<string, unknown>;
interface Config {
  providers: { id: string; authorize: Authorize }[];
  callbacks: {
    jwt: (a: { token: Token; user?: { id: string; sessionVersion?: number } }) => Promise<Token | null>;
    session: (a: { session: { user: Record<string, unknown> }; token: Token }) => Promise<{ user: Record<string, unknown> }>;
  };
}
let config: Config;
vi.mock("next-auth", () => ({
  default: (c: Config) => {
    config = c;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
  CredentialsSignin: class extends Error {},
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (opts: unknown) => opts }));
vi.mock("@/lib/auth/plex", () => ({ getPlexUser: vi.fn(), isPlexEnabled: vi.fn() }));

let prisma: PrismaClient;
let seq = 0;
const signIn = (username: string, password: string) =>
  config.providers.find((p) => p.id === "credentials")!.authorize({ username, password });

beforeAll(async () => {
  prisma = await testPrisma();
  await import("@/lib/auth/config");
});

async function account(extra: Record<string, unknown> = {}) {
  const name = `user${seq++}`;
  const user = await prisma.user.create({
    data: { name, email: `${name}@example.test`, password: await bcrypt.hash("right-pw", 4), ...extra },
  });
  return { ...user, name };
}

describe("Lexarr password sign-in", () => {
  it("signs in by name or by email", async () => {
    const u = await account();
    expect(await signIn(u.name, "right-pw")).toMatchObject({ id: u.id, name: u.name, sessionVersion: 0 });
    expect(await signIn(u.email!, "right-pw")).toMatchObject({ id: u.id });
  });

  it("refuses a wrong password, an unknown name and an empty field", async () => {
    const u = await account();
    expect(await signIn(u.name, "wrong")).toBeNull();
    expect(await signIn("nobody-here", "right-pw")).toBeNull();
    expect(await signIn(u.name, "")).toBeNull();
  });

  it("refuses an account that only signs in with Jellyfin", async () => {
    const u = await prisma.user.create({ data: { name: `jf${seq++}`, jellyfinId: `jf-${seq++}` } });
    expect(await signIn(u.name, "anything")).toBeNull();
  });

  it("locks an account after 20 wrong passwords, even for the right one, and a success clears the count", async () => {
    const a = await account();
    for (let i = 0; i < 19; i++) await signIn(a.name, "wrong");
    expect(await signIn(a.name, "right-pw")).not.toBeNull(); // 19: still allowed, and resets
    for (let i = 0; i < 20; i++) await signIn(a.name, "wrong");
    expect(await signIn(a.name, "right-pw")).toBeNull();
    // Another account isn't affected.
    const b = await account();
    expect(await signIn(b.name, "right-pw")).not.toBeNull();
  });
});

describe("session checks", () => {
  it("puts the account's id, role and auto-approve on the session", async () => {
    const u = await account({ role: "admin", autoApprove: true });
    const token = (await config.callbacks.jwt({ token: {}, user: { id: u.id, sessionVersion: 0 } }))!;
    const s = await config.callbacks.session({ session: { user: {} }, token });
    expect(s.user).toMatchObject({ id: u.id, role: "admin", autoApprove: true });
  });

  it("ends the session when the password is reset or the role changes (sessionVersion bumped)", async () => {
    const u = await account();
    const token = (await config.callbacks.jwt({ token: {}, user: { id: u.id, sessionVersion: 0 } }))!;
    expect(await config.callbacks.jwt({ token })).not.toBeNull();
    await prisma.user.update({ where: { id: u.id }, data: { sessionVersion: { increment: 1 } } });
    expect(await config.callbacks.jwt({ token })).toBeNull();
  });

  it("ends the session when the account is deleted", async () => {
    const u = await account();
    const token = (await config.callbacks.jwt({ token: {}, user: { id: u.id, sessionVersion: 0 } }))!;
    await prisma.user.delete({ where: { id: u.id } });
    expect(await config.callbacks.jwt({ token })).toBeNull();
  });

  it("keeps sessions from before sessionVersion existed (no version counts as 0)", async () => {
    const u = await account();
    expect(await config.callbacks.jwt({ token: { userId: u.id } })).not.toBeNull();
  });
});
