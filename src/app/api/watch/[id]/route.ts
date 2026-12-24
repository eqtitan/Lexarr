import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth/config";
import { watchUrl } from "@/lib/arr/jellyfin";
import { watchTargetFor } from "@/lib/watch-target";

/**
 * "Watch" on an available request: redirects to the title's own page in
 * Jellyfin when it can be found (needs JELLYFIN_API_KEY), else to a
 * Jellyfin search for it, as before.
 *
 * The request's owner or an admin only; 404 otherwise, so ids don't leak.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!session || !userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const request = await prisma.request.findUnique({
    where: { id },
    select: { userId: true, mediaType: true, externalId: true, title: true, year: true, arrId: true },
  });
  if (!request || (session.user?.role !== "admin" && request.userId !== userId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.redirect(await watchUrl(await watchTargetFor(request)), 302);
}
