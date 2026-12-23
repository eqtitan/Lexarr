/**
 * A user cancelling their own request from My Requests.
 *
 * Only while nothing has reached an app and nothing is about to: a request
 * waiting for approval, or one that failed without ever reaching Radarr,
 * Sonarr, Lidarr or LazyLibrarian. Not an approved one that hasn't
 * arrived yet: the send (or Tier A's resend) may be on its way, and the
 * app would end up with a title Lexarr calls cancelled. Once an app has
 * the title, cancelling means
 * unmonitoring it there, which can take away something someone else
 * wants, so that stays with an admin (services/admin.ts cancelRequest).
 */
import { prisma } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { logAudit } from "@/lib/audit";
import { updateRequestIfStatus } from "@/lib/request-transition";
import type { MediaType } from "@/types";

/** Statuses a request may be cancelled by its owner from, if no app has it. */
const OWNER_CANCELLABLE = ["pending", "failed"] as const;

export const REQUESTER_CANCEL_NOTE = "Cancelled by the requester";

export class CancelOwnError extends Error {
  constructor(
    public readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "CancelOwnError";
  }
}

/** Has an app got this request? Mirrors SENT_TO_ARR (status-checker/shared.ts). */
function sentToApp(r: { mediaType: string; arrId: number | null; externalId2: string | null }): boolean {
  return r.arrId != null || (r.mediaType === "book" && r.externalId2 != null && r.externalId2 !== "0");
}

/** Can the owner cancel it? Shared with the My Requests list. */
export function canCancelOwn(r: { status: string; mediaType: string; arrId: number | null; externalId2: string | null }): boolean {
  return (OWNER_CANCELLABLE as readonly string[]).includes(r.status) && (r.status === "pending" || !sentToApp(r));
}

export async function cancelOwnRequest(requestId: string, user: { id: string; name: string }): Promise<void> {
  const request = await prisma.request.findUnique({ where: { id: requestId } });
  // 404, not 403, for someone else's request: don't say whether it exists.
  if (!request || request.userId !== user.id) throw new CancelOwnError(404, "Request not found");
  if (!canCancelOwn(request)) {
    throw new CancelOwnError(
      409,
      request.status === "cancelled"
        ? "This request is already cancelled."
        : "This one is already on its way, so only an admin can cancel it now.",
    );
  }

  // Guarded on the status we read: an approval that lands at the same
  // moment wins, and the user is told to ask an admin.
  // The note says who cancelled it, on My Requests and the admin views
  // alike (otherwise it reads "Cancelled by an admin").
  const cancelled = await updateRequestIfStatus(requestId, request.status, {
    status: "cancelled",
    adminNote: REQUESTER_CANCEL_NOTE,
  });
  if (!cancelled) throw new CancelOwnError(409, "This request just changed. Refresh and try again.");

  await prisma.pipelineEvent.create({
    data: { requestId, event: "cancelled", detail: JSON.stringify({ by: "requester" }) },
  });
  void logAudit(user.id, "cancel_own_request", { type: "request", id: requestId }, { from: request.status });
  void notify({
    event: "cancelled",
    title: request.title,
    mediaType: request.mediaType as MediaType,
    status: "cancelled",
    user: user.name,
    detail: "Cancelled by the requester",
  });
}
