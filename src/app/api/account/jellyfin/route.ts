import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { checkRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";
import { getJellyfinLink, linkJellyfin, unlinkJellyfin, type LinkResult } from "@/lib/services/jellyfin-link";

/**
 * The signed-in user's Jellyfin link: GET says whether there is one, POST
 * { username, password } links their Jellyfin login (proven with its
 * password), DELETE removes the link. Rules in lib/services/jellyfin-link.ts.
 */
async function userId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

const reply = (r: LinkResult) =>
  r.ok ? NextResponse.json({ success: true }) : NextResponse.json({ error: r.error }, { status: r.status });

export async function GET() {
  const id = await userId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const state = await getJellyfinLink(id);
  if (!state) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(state);
}

export async function POST(req: NextRequest) {
  // Same budget as sign-in: this checks a password.
  const rate = await checkRateLimit(`jellyfin-link:${getClientIp(req.headers)}`, RATE_LIMITS.auth);
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many attempts. Try again shortly." }, { status: 429 });
  }
  const id = await userId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  return reply(await linkJellyfin(id, username, password));
}

export async function DELETE() {
  const id = await userId();
  if (!id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return reply(await unlinkJellyfin(id));
}
