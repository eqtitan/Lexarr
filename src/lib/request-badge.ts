/** Status badge shown on the My Requests page. */

export interface BadgeRequest {
  status: string;
  lastError?: string | null;
  /** Admin reason, shown on a denied or cancelled request */
  adminNote?: string | null;
}

// Plain words for the people who made the request, not *arr terms.
export const statusLabels: Record<string, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  downloading: "Downloading",
  available: "Ready",
  denied: "Not approved",
  failed: "Couldn't get it",
  stalled: "Stuck",
  cancelled: "Cancelled",
};

/**
 * Derive a short, user-friendly badge label for the request pill.
 * When the poller has surfaced a reason, prefer it over the generic status word
 * so users see "Not Found", "Unreleased", etc. instead of "Downloading" forever.
 */
export function deriveBadge(req: BadgeRequest): { label: string; tooltip: string } {
  const err = (req.lastError || "").trim();
  const lower = err.toLowerCase();

  // Stalled — broken down by reason
  if (req.status === "stalled") {
    if (lower.includes("no releases found") || lower.includes("indexers returned nothing")) {
      return { label: "Not found yet", tooltip: err };
    }
    if (lower.includes("partial")) {
      return { label: "Partly downloaded", tooltip: err };
    }
    if (lower.includes("no progress")) {
      return { label: "Stuck", tooltip: err };
    }
    return { label: "Stuck", tooltip: err || "Stuck — no progress detected" };
  }

  // Failed — includes arrId drift + max-retries
  if (req.status === "failed") {
    if (lower.includes("tracker drift") || lower.includes("arrid")) {
      return { label: "Request again", tooltip: err };
    }
    if (lower.includes("not yet released")) {
      return { label: "Not out yet", tooltip: err };
    }
    // "Couldn't find it", not "Not found": next to the stalled "Not found
    // yet" the two read as the same thing.
    return { label: "Couldn't find it", tooltip: err || "Could not be delivered" };
  }

  // Closed by an admin: the reason is theirs, not a leftover poller error
  if (req.status === "denied" || req.status === "cancelled") {
    const label = statusLabels[req.status];
    return { label, tooltip: req.adminNote?.trim() || `${label} by an admin` };
  }

  // Approved but carrying a diagnostic note (e.g. "Awaiting release")
  if (req.status === "approved" && err) {
    if (lower.includes("awaiting release") || lower.includes("not yet released")) {
      return { label: "Not out yet", tooltip: err };
    }
  }

  return {
    label: statusLabels[req.status] || req.status,
    tooltip: err || statusLabels[req.status] || req.status,
  };
}


/**
 * One plain sentence under a request on My Requests: what's happening and
 * whether the person needs to do anything. The technical reason (indexer
 * results, *arr errors) stays in the badge's tooltip and the timeline.
 */
export function statusHint(req: BadgeRequest): string | null {
  const { label } = deriveBadge(req);
  switch (req.status) {
    case "pending":
      return "An admin needs to approve this first.";
    case "approved":
      return label === "Not out yet"
        ? "It isn't out yet. Lexarr will get it once it's released."
        : "Approved. Lexarr is looking for it.";
    case "downloading":
      return "On its way.";
    case "available":
      return null;
    case "stalled":
      return label === "Partly downloaded"
        ? "The download stopped partway. Lexarr keeps trying, or an admin can retry."
        : "Nothing found yet. Lexarr keeps checking, or an admin can retry.";
    case "failed":
      if (label === "Request again") return "It was removed from the library. Request it again.";
      if (label === "Not out yet") return "It isn't out yet. Request it again once it's released.";
      return "Lexarr couldn't get this. Ask an admin to retry.";
    default:
      return null;
  }
}
