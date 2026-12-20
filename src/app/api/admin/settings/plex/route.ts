import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { logAudit } from "@/lib/audit";
import { log } from "@/lib/log";
import { setPlexServers } from "@/lib/settings";
import { allowedPlexServers, envPlexServerIds, ownedPlexServers, plexMode } from "@/lib/auth/plex";

/**
 * Admin-only: which Plex server(s) people may sign in through.
 *
 * GET    → `{ mode, servers, lockedByEnv }`
 * PUT    `{ plexToken }` → connects every server that Plex account owns.
 *        The token comes from the Plex pin flow (/api/auth/plex) and is
 *        used once here, never stored.
 * DELETE → disconnects, which turns Plex sign-in off.
 *
 * PLEX_SERVER_ID, when set, wins over what's saved here (lockedByEnv).
 */

async function state() {
  return {
    mode: await plexMode(),
    servers: await allowedPlexServers(),
    lockedByEnv: envPlexServerIds().length > 0,
  };
}

async function adminId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.role === "admin" && session.user.id ? session.user.id : null;
}

export async function GET() {
  if (!(await adminId())) return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  return NextResponse.json(await state());
}

export async function PUT(req: NextRequest) {
  const id = await adminId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 403 });

  const body = await req.json().catch(() => null);
  const plexToken = body && typeof body === "object" ? (body as { plexToken?: unknown }).plexToken : undefined;
  if (typeof plexToken !== "string" || !plexToken) {
    return NextResponse.json({ error: "Expected { plexToken: string }" }, { status: 400 });
  }

  let owned;
  try {
    owned = await ownedPlexServers(plexToken);
  } catch (err) {
    log.warn("plex: listing servers to connect failed", { err });
    return NextResponse.json({ error: "Couldn't reach Plex. Try again shortly." }, { status: 502 });
  }
  if (owned.length === 0) {
    return NextResponse.json(
      { error: "That Plex account doesn't own a Plex Media Server. Sign in with the account that runs your server." },
      { status: 400 },
    );
  }

  await setPlexServers(owned);
  void logAudit(id, "update_settings", { type: "settings", id: "auth.plexServers" }, { servers: owned.map((s) => s.name) });
  return NextResponse.json(await state());
}

export async function DELETE() {
  const id = await adminId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  await setPlexServers([]);
  void logAudit(id, "update_settings", { type: "settings", id: "auth.plexServers" }, { servers: [] });
  return NextResponse.json(await state());
}
