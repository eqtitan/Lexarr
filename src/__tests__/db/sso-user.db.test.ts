/**
 * Plex/Jellyfin sign-in provisioning against a real SQLite DB: the
 * User.name and User.email unique constraints used to fail a sign-in
 * whose display name matched an existing account.
 */
import { useTestDb, testPrisma } from "../helpers/test-db";
import { describe, it, expect } from "vitest";
import { upsertSsoUser } from "@/lib/auth/sso-user";

useTestDb();

describe("upsertSsoUser", () => {
  it("makes the first real user admin, later ones plain users", async () => {
    const first = await upsertSsoUser("jellyfin", { externalId: "jf-1", name: "alice" });
    const second = await upsertSsoUser("jellyfin", { externalId: "jf-2", name: "bob" });
    expect(first).toMatchObject({ name: "alice", role: "admin", autoApprove: true, jellyfinId: "jf-1" });
    expect(second).toMatchObject({ name: "bob", role: "user", autoApprove: false });
  });

  it("gives a Jellyfin user a distinct name when a Lexarr account has theirs", async () => {
    const prisma = await testPrisma();
    const local = await prisma.user.create({ data: { name: "bob", password: "hash", role: "admin" } });
    const jf = await upsertSsoUser("jellyfin", { externalId: "jf-bob", name: "bob" });
    expect(jf.id).not.toBe(local.id);
    expect(jf.name).toBe("bob (Jellyfin)");
    // The existing account is untouched and not linked.
    expect(await prisma.user.findUnique({ where: { id: local.id } })).toMatchObject({ name: "bob", jellyfinId: null });
  });

  it("numbers further namesakes", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "bob" } });
    await prisma.user.create({ data: { name: "bob (Plex)" } });
    const plex = await upsertSsoUser("plex", { externalId: "p-1", name: "bob" });
    expect(plex.name).toBe("bob (Plex) 2");
  });

  it("finds the same user on the next sign-in and keeps their name", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "bob" } });
    const a = await upsertSsoUser("jellyfin", { externalId: "jf-bob", name: "bob" });
    const b = await upsertSsoUser("jellyfin", { externalId: "jf-bob", name: "bob", avatar: "http://x/a.png" });
    expect(b.id).toBe(a.id);
    expect(b.name).toBe("bob (Jellyfin)");
    expect(b.avatar).toBe("http://x/a.png");
  });

  it("follows a rename, unless the new name is taken", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "carol" } });
    const u = await upsertSsoUser("plex", { externalId: "p-9", name: "dave" });
    expect((await upsertSsoUser("plex", { externalId: "p-9", name: "dave2" })).name).toBe("dave2");
    const renamed = await upsertSsoUser("plex", { externalId: "p-9", name: "carol" });
    expect(renamed.id).toBe(u.id);
    expect(renamed.name).toBe("carol (Plex)");
  });

  it("skips a Plex email another account already has instead of failing", async () => {
    const prisma = await testPrisma();
    await prisma.user.create({ data: { name: "local", email: "same@example.com" } });
    const plex = await upsertSsoUser("plex", { externalId: "p-2", name: "plexer", email: "same@example.com" });
    expect(plex.email).toBeNull();
    const own = await upsertSsoUser("plex", { externalId: "p-3", name: "other", email: "own@example.com" });
    expect(own.email).toBe("own@example.com");
  });
});
