import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { getDailyRetryEnabled, setDailyRetryEnabled } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { DAILY_RETRY_MAX } from "@/lib/status-checker/daily-retry";

/**
 * Admin-only switch for the daily retry of released titles that failed
 * (src/lib/status-checker/daily-retry.ts).
 *
 * GET returns `{ enabled, maxTries }`. PUT accepts `{ enabled: boolean }`.
 */

export async function GET() {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  return NextResponse.json({ enabled: await getDailyRetryEnabled(), maxTries: DAILY_RETRY_MAX });
}

export async function PUT(req: NextRequest) {
  const session = await auth();
  const adminId = session?.user?.id;
  if (session?.user?.role !== "admin" || !adminId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "Expected { enabled: boolean }" }, { status: 400 });
  }
  await setDailyRetryEnabled(body.enabled);
  void logAudit(adminId, "update_settings", { type: "settings", id: "pipeline.dailyRetry" }, { enabled: body.enabled });
  return NextResponse.json({ enabled: body.enabled, maxTries: DAILY_RETRY_MAX });
}
