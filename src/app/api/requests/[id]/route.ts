import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { checkRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";
import { cancelOwnRequest, CancelOwnError } from "@/lib/services/cancel-own";

/**
 * DELETE — the signed-in user cancels their own request, while no app has
 * it yet. Rules live in src/lib/services/cancel-own.ts. Someone else's
 * request answers 404, so ids don't leak.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const rate = await checkRateLimit(`cancel-own:${getClientIp(req.headers)}`, RATE_LIMITS.request);
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many requests. Try again shortly." }, { status: 429 });
  }
  const session = await auth();
  const userId = session?.user?.id;
  if (!session || !userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  try {
    await cancelOwnRequest(id, { id: userId, name: session.user?.name || "Unknown" });
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    if (err instanceof CancelOwnError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
