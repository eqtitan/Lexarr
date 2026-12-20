/**
 * Who may sign in with Plex, and what that sign-in does (see PlexMode in
 * ./plex.ts). Kept out of the NextAuth config so it can be tested alone.
 */
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { logAudit } from "@/lib/audit";
import { setPlexServers } from "@/lib/settings";
import { allowedPlexServers, getPlexUser, hasPlexServerAccess, ownedPlexServers, plexMode } from "@/lib/auth/plex";
import { upsertSsoUser } from "@/lib/auth/sso-user";

/** The Lexarr user for this Plex token, or null when they may not sign in. */
export async function authorizePlex(plexToken: string): Promise<User | null> {
  const mode = await plexMode();
  if (mode === "off") return null;

  const plexUser = await getPlexUser(plexToken);
  const profile = {
    externalId: plexUser.plexId,
    name: plexUser.name,
    email: plexUser.email,
    avatar: plexUser.avatar,
  };

  if (mode === "on") {
    const ids = (await allowedPlexServers()).map((s) => s.id);
    if (!(await hasPlexServerAccess(plexToken, ids))) {
      log.warn("auth: Plex sign-in refused, account has no access to this Plex server", { plexId: plexUser.plexId });
      return null;
    }
    return upsertSsoUser("plex", profile);
  }

  // "claim": no server connected yet. Only the person setting Lexarr up
  // gets in -- the first user, or an admin already linked to this Plex
  // account -- and their own servers become the allowed ones.
  const [admin, existing] = await Promise.all([
    prisma.user.findFirst({ where: { role: "admin" }, select: { id: true } }),
    prisma.user.findUnique({ where: { plexId: plexUser.plexId }, select: { role: true } }),
  ]);
  if (admin && existing?.role !== "admin") {
    log.warn("auth: Plex sign-in refused, no Plex server connected yet (an admin connects one in Settings)", {
      plexId: plexUser.plexId,
    });
    return null;
  }
  const owned = await ownedPlexServers(plexToken);
  if (owned.length === 0) {
    log.warn("auth: Plex sign-in refused, this Plex account owns no server to connect", { plexId: plexUser.plexId });
    return null;
  }
  const user = await upsertSsoUser("plex", profile);
  // Two first sign-ins at once: only the one that became admin connects.
  if (user.role !== "admin") return null;
  await setPlexServers(owned);
  log.info("auth: Plex server connected by the admin's first Plex sign-in", { servers: owned.map((s) => s.name) });
  void logAudit(user.id, "update_settings", { type: "settings", id: "auth.plexServers" }, {
    servers: owned.map((s) => s.name),
    via: "first Plex sign-in",
  });
  return user;
}
