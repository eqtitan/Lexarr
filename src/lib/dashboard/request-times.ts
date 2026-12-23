/**
 * When a pipeline request was last retried and last checked, for the admin
 * dashboard ("Retried 7×" alone doesn't say whether that was today or last
 * month). Pure helpers, shared by the dashboard route and its tests.
 */

export interface TimedEvent {
  event: string;
  detail: string | null;
  createdAt: Date;
}

function parseDetail(detail: string | null): Record<string, unknown> {
  if (!detail) return {};
  try {
    const v: unknown = JSON.parse(detail);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function latest(events: TimedEvent[], match: (e: TimedEvent) => boolean): Date | null {
  let at: Date | null = null;
  for (const e of events) if (match(e) && (!at || e.createdAt > at)) at = e.createdAt;
  return at;
}

/**
 * Last manual retry (an admin pressed Retry: a "retried" event) and last
 * automatic attempt (Tier A's resend: "sent_to_arr" with autoRetry,
 * "retry_failed", or the final "failed" with reason max_retries).
 */
export function lastRetryTimes(events: TimedEvent[]): { lastRetriedAt: Date | null; lastAutoRetryAt: Date | null } {
  return {
    lastRetriedAt: latest(events, (e) => e.event === "retried"),
    lastAutoRetryAt: latest(events, (e) => {
      if (e.event === "retry_failed") return true;
      if (e.event === "sent_to_arr") return parseDetail(e.detail).autoRetry === true;
      if (e.event === "failed") return parseDetail(e.detail).reason === "max_retries";
      return false;
    }),
  };
}

/** The later of two times, either of which may be missing. */
export function laterOf(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

/** "just now", "12m ago", "5h ago", "3d ago". */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}
