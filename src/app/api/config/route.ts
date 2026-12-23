import { NextResponse } from "next/server";
import { availableMediaTypes } from "@/lib/arr/configured";
import { env } from "@/lib/env";
import { prisma } from "@/lib/db";
import { isPlexEnabled } from "@/lib/auth/plex";

/**
 * Can someone create an account right now? Mirrors registerUser(): the
 * first user (no admin yet) always can; after that only with
 * REGISTRATION_OPEN=true. On a DB error the login page keeps the tab and
 * the register route still decides.
 */
async function registrationOpen(): Promise<boolean> {
  if (env().REGISTRATION_OPEN === "true") return true;
  try {
    return !(await prisma.user.findFirst({ where: { role: "admin" }, select: { id: true } }));
  } catch {
    return true;
  }
}

/** Does any account sign in with Jellyfin yet? Until one does, the login
 *  page opens on the Lexarr tab: on an install that started with Lexarr
 *  passwords, the Jellyfin tab would make everyone a new, empty account. */
async function jellyfinInUse(): Promise<boolean> {
  try {
    return !!(await prisma.user.findFirst({ where: { jellyfinId: { not: null } }, select: { id: true } }));
  } catch {
    return true;
  }
}

/**
 * Public configuration endpoint.
 * Returns non-sensitive settings needed by the client.
 */
export async function GET() {
  return NextResponse.json({
    jellyfinUrl: env().JELLYFIN_URL || null,
    // Feature flags — control optional login methods without a rebuild
    plexEnabled: isPlexEnabled(),
    // Media types this install takes requests for (Radarr, Sonarr and
    // Lidarr are each optional); the search bar hides the others.
    mediaTypes: availableMediaTypes(),
    jellyfinEnabled: env().AUTH_JELLYFIN_ENABLED !== "false", // default on
    jellyfinInUse: await jellyfinInUse(),
    // The login page hides its Register tab when sign-ups are closed.
    registrationOpen: await registrationOpen(),
    // (M2-02) Base URL the Diagnose modal uses for Unraid container deep links.
    // No IP-shaped fallback — falls back to null like jellyfinUrl above when unset.
    unraidBaseUrl: env().UNRAID_BASE_URL || null,
  });
}
