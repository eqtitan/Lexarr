import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { appSettingsView, saveAppSettings } from "@/lib/app-settings";
import { logAudit } from "@/lib/audit";

/**
 * Admin-only: app addresses and API keys saved in Lexarr instead of .env
 * (src/lib/app-settings.ts).
 *
 * GET lists every field with where its value comes from. API keys are
 * never returned, only their last 4 characters.
 * PUT takes `{ changes: { RADARR_URL: "http://…", SONARR_API_KEY: null, … } }`:
 * a string saves, null clears. Fields set in .env are refused.
 */

export async function GET() {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  return NextResponse.json({ settings: await appSettingsView() });
}

export async function PUT(req: NextRequest) {
  const session = await auth();
  const adminId = session?.user?.id;
  if (session?.user?.role !== "admin" || !adminId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const body: unknown = await req.json().catch(() => null);
  const changes = body && typeof body === "object" ? (body as { changes?: unknown }).changes : undefined;
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    return NextResponse.json({ error: "Expected { changes: { NAME: value | null } }" }, { status: 400 });
  }

  const result = await saveAppSettings(changes as Record<string, unknown>);
  if (!result.ok) {
    return NextResponse.json({ error: "Some values weren't saved", fields: result.errors }, { status: 400 });
  }
  if (result.changed.length > 0) {
    // Names only: the audit log never holds an address or key.
    void logAudit(adminId, "update_settings", { type: "settings", id: "apps.connections" }, { changed: result.changed });
  }
  return NextResponse.json({ settings: await appSettingsView() });
}
