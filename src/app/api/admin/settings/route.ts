import { NextResponse } from "next/server";
import { arrConfigured } from "@/lib/arr/configured";
import { auth } from "@/lib/auth/config";
import * as radarr from "@/lib/arr/radarr";
import * as sonarr from "@/lib/arr/sonarr";
import * as lidarr from "@/lib/arr/lidarr";
import * as lazylibrarian from "@/lib/arr/lazylibrarian";

async function checkService(name: string, healthFn: () => Promise<unknown>) {
  try {
    await healthFn();
    return { name, healthy: true };
  } catch (err: unknown) {
    return { name, healthy: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function GET() {
  const session = await auth();
  const role = session?.user?.role;
  if (role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  // Apps this install doesn't use (no API key) aren't listed.
  const services = await Promise.all([
    ...(arrConfigured("radarr") ? [checkService("Radarr", radarr.health)] : []),
    ...(arrConfigured("sonarr") ? [checkService("Sonarr", sonarr.health)] : []),
    ...(arrConfigured("lidarr") ? [checkService("Lidarr", lidarr.health)] : []),
    checkService("LazyLibrarian", lazylibrarian.health),
  ]);

  return NextResponse.json({ services });
}
