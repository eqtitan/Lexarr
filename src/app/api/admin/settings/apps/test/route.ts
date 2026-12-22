import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { TESTABLE_APPS, testConnection, type TestableApp } from "@/lib/arr/test-connection";

/**
 * Admin-only: try one app's address and key (the "Test" button).
 * Body: `{ app: "radarr", url?: string, apiKey?: string }`; missing values
 * fall back to the ones in use now. Answers `{ ok, message }`.
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const body: unknown = await req.json().catch(() => null);
  const b = (body && typeof body === "object" ? body : {}) as { app?: unknown; url?: unknown; apiKey?: unknown };
  if (typeof b.app !== "string" || !TESTABLE_APPS.includes(b.app as TestableApp)) {
    return NextResponse.json({ error: `app must be one of ${TESTABLE_APPS.join(", ")}` }, { status: 400 });
  }
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return NextResponse.json(await testConnection(b.app as TestableApp, { url: str(b.url), apiKey: str(b.apiKey) }));
}
