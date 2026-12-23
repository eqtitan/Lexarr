/**
 * What the bell in the top bar shows a user: their requests that became
 * ready, weren't approved, couldn't be found or got stuck in the last
 * week. Nothing new is stored: "ready" comes from availableAt (as the
 * bell always did, with the request id as the notification id, so items
 * already seen stay seen), the rest from the pipeline events Lexarr
 * already records.
 *
 * Only what the request still is counts: a request that got stuck and
 * then arrived shows once, as ready, not twice.
 */
import { prisma } from "@/lib/db";

export type UserNotificationKind = "available" | "denied" | "failed" | "stalled";

export interface UserNotification {
  /** The request id for "ready"; the event id otherwise, so a request
   *  that fails again later is new again. */
  id: string;
  requestId: string;
  kind: UserNotificationKind;
  title: string;
  mediaType: string;
  posterPath: string | null;
  at: string;
  /** One plain line for the user. Never the technical error. */
  message: string;
  /** Where tapping it goes. */
  href: string;
}

export const USER_NOTIFICATION_DAYS = 7;
const PROBLEM_KINDS: UserNotificationKind[] = ["denied", "failed", "stalled"];

const TYPE_WORD: Record<string, string> = { movie: "Movie", tv: "Show", music: "Album", book: "Book" };

function message(kind: UserNotificationKind, mediaType: string, adminNote: string | null): string {
  const what = TYPE_WORD[mediaType] ?? "It";
  switch (kind) {
    case "available":
      return `${what} is ready`;
    case "denied":
      return adminNote ? `Not approved: ${adminNote}` : "Not approved";
    case "failed":
      return "Couldn't be found. An admin can try again.";
    case "stalled":
      return "Stuck for now. Still looking.";
  }
}

export async function listUserNotifications(
  userId: string,
  opts: { watchInJellyfin: boolean; now?: Date },
): Promise<UserNotification[]> {
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - USER_NOTIFICATION_DAYS * 24 * 60 * 60 * 1000);
  const href = (id: string, kind: UserNotificationKind) =>
    kind === "available" && opts.watchInJellyfin ? `/api/watch/${id}` : `/requests?open=${encodeURIComponent(id)}`;

  const [ready, events] = await Promise.all([
    prisma.request.findMany({
      where: { userId, status: "available", availableAt: { gte: cutoff } },
      orderBy: { availableAt: "desc" },
      take: 20,
      select: { id: true, title: true, mediaType: true, posterPath: true, availableAt: true },
    }),
    prisma.pipelineEvent.findMany({
      where: { event: { in: PROBLEM_KINDS }, createdAt: { gte: cutoff }, request: { userId } },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        event: true,
        createdAt: true,
        request: {
          select: { id: true, title: true, mediaType: true, posterPath: true, status: true, adminNote: true },
        },
      },
    }),
  ]);

  const out: UserNotification[] = ready.map((r) => ({
    id: r.id,
    requestId: r.id,
    kind: "available" as const,
    title: r.title,
    mediaType: r.mediaType,
    posterPath: r.posterPath,
    at: (r.availableAt ?? now).toISOString(),
    message: message("available", r.mediaType, null),
    href: href(r.id, "available"),
  }));

  const seenRequests = new Set<string>();
  for (const e of events) {
    const r = e.request;
    // Newest event per request only, and only while the request is still there.
    if (seenRequests.has(r.id)) continue;
    seenRequests.add(r.id);
    const kind = e.event as UserNotificationKind;
    if (r.status !== kind) continue;
    out.push({
      id: e.id,
      requestId: r.id,
      kind,
      title: r.title,
      mediaType: r.mediaType,
      posterPath: r.posterPath,
      at: e.createdAt.toISOString(),
      message: message(kind, r.mediaType, r.adminNote),
      href: href(r.id, kind),
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20);
}
