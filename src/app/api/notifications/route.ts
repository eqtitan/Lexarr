import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { env } from "@/lib/env";
import { listUserNotifications } from "@/lib/services/user-notifications";

/**
 * The signed-in user's notifications for the bell: requests that became
 * ready, weren't approved, couldn't be found or got stuck in the last week.
 * Rules live in src/lib/services/user-notifications.ts.
 */
export async function GET() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!session || !userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const notifications = await listUserNotifications(userId, { watchInJellyfin: !!env().JELLYFIN_URL });
  return NextResponse.json({ notifications });
}
