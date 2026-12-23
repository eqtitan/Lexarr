/**
 * Linking a Jellyfin login to an existing Lexarr account.
 *
 * Installs that started with Lexarr passwords have accounts (with their
 * requests, and the admin) that Jellyfin sign-in doesn't know: signing in
 * with Jellyfin made a new, empty account. A signed-in user can link their
 * own Jellyfin login here, proving it with their Jellyfin password. After
 * that, Jellyfin sign-in opens this account.
 *
 * - Never linked because names match: only the Jellyfin password proves it.
 * - A Jellyfin login that already has its own Lexarr account is refused;
 *   an admin removes that account first if it should be this one.
 * - Same lockout as Jellyfin sign-in ("jf:" + Jellyfin name), so this
 *   isn't a way to guess Jellyfin passwords.
 * - Unlinking is only for accounts with a Lexarr password, so nobody
 *   locks themselves out.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { log } from "@/lib/log";
import { logAudit } from "@/lib/audit";
import { clearFailures, isLockedOut, recordFailure } from "@/lib/login-lockout";
import { authenticateJellyfin, JellyfinRejectedError, JellyfinUnreachableError } from "@/lib/auth/jellyfin";

export interface JellyfinLinkState {
  linked: boolean;
  /** Has a Lexarr password, so it can sign in without Jellyfin. */
  hasPassword: boolean;
  /** Jellyfin sign-in is on for this install. */
  available: boolean;
}

export type LinkResult = { ok: true } | { ok: false; status: number; error: string };

const fail = (status: number, error: string): LinkResult => ({ ok: false, status, error });

function jellyfinAvailable(): boolean {
  return env().AUTH_JELLYFIN_ENABLED !== "false";
}

export async function getJellyfinLink(userId: string): Promise<JellyfinLinkState | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { jellyfinId: true, password: true } });
  if (!user) return null;
  return { linked: !!user.jellyfinId, hasPassword: !!user.password, available: jellyfinAvailable() };
}

export async function linkJellyfin(userId: string, username: string, password: string): Promise<LinkResult> {
  if (!jellyfinAvailable()) return fail(404, "Jellyfin sign-in is turned off on this server.");
  if (!username || !password) return fail(400, "Enter your Jellyfin name and password.");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { jellyfinId: true } });
  if (!user) return fail(401, "Unauthorized");
  if (user.jellyfinId) return fail(409, "This account is already linked to Jellyfin.");

  const lockName = `jf:${username}`;
  if (await isLockedOut(lockName)) {
    return fail(429, "Too many wrong passwords for that Jellyfin name. Try again in a few minutes.");
  }
  let jf: Awaited<ReturnType<typeof authenticateJellyfin>>;
  try {
    jf = await authenticateJellyfin(username, password);
  } catch (err: unknown) {
    if (err instanceof JellyfinUnreachableError) {
      log.warn("account: Jellyfin can't be reached for linking", { err });
      return fail(503, "Jellyfin isn't answering right now. Try again in a moment.");
    }
    if (err instanceof JellyfinRejectedError) {
      log.error("account: Jellyfin turned down the link request", { status: err.status });
      return fail(502, "Jellyfin turned down Lexarr's request. Tell your Lexarr admin.");
    }
    throw err;
  }
  if (!jf || !jf.jellyfinId) {
    await recordFailure(lockName);
    return fail(400, "Jellyfin didn't accept that name and password.");
  }
  await clearFailures(lockName);

  const owner = await prisma.user.findUnique({ where: { jellyfinId: jf.jellyfinId }, select: { id: true } });
  if (owner && owner.id !== userId) {
    return fail(
      409,
      "That Jellyfin login already has its own Lexarr account. Ask your Lexarr admin to remove that account first, then link it here.",
    );
  }
  try {
    const written = await prisma.user.updateMany({
      where: { id: userId, jellyfinId: null },
      data: { jellyfinId: jf.jellyfinId, ...(jf.avatar ? { avatar: jf.avatar } : {}) },
    });
    if (written.count === 0) return fail(409, "This account is already linked to Jellyfin.");
  } catch (err: unknown) {
    // Linked to another account between the check above and now.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return fail(409, "That Jellyfin login already has its own Lexarr account.");
    }
    throw err;
  }
  void logAudit(userId, "link_jellyfin", { type: "user", id: userId });
  return { ok: true };
}

export async function unlinkJellyfin(userId: string): Promise<LinkResult> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { jellyfinId: true, password: true } });
  if (!user) return fail(401, "Unauthorized");
  if (!user.jellyfinId) return fail(409, "This account isn't linked to Jellyfin.");
  if (!user.password) {
    return fail(409, "This account signs in only with Jellyfin, so it can't be unlinked.");
  }
  await prisma.user.update({ where: { id: userId }, data: { jellyfinId: null } });
  void logAudit(userId, "unlink_jellyfin", { type: "user", id: userId });
  return { ok: true };
}
