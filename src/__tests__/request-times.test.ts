import { describe, it, expect } from "vitest";
import { lastRetryTimes, laterOf, timeAgo } from "@/lib/dashboard/request-times";

const at = (iso: string) => new Date(iso);

describe("lastRetryTimes", () => {
  it("takes the newest manual retry and the newest automatic attempt", () => {
    const r = lastRetryTimes([
      { event: "retried", detail: '{"retryCount":1}', createdAt: at("2026-12-01T10:00:00Z") },
      { event: "retried", detail: '{"retryCount":2}', createdAt: at("2026-12-20T10:00:00Z") },
      { event: "retry_failed", detail: '{"attempt":1}', createdAt: at("2026-12-02T10:00:00Z") },
      { event: "sent_to_arr", detail: '{"autoRetry":true,"attempt":2}', createdAt: at("2026-12-03T10:00:00Z") },
      { event: "sent_to_arr", detail: null, createdAt: at("2026-12-21T10:00:00Z") },
    ]);
    expect(r.lastRetriedAt).toEqual(at("2026-12-20T10:00:00Z"));
    expect(r.lastAutoRetryAt).toEqual(at("2026-12-03T10:00:00Z"));
  });

  it("counts the final max-retries failure as an automatic attempt, not other failures", () => {
    const r = lastRetryTimes([
      { event: "failed", detail: '{"reason":"max_retries"}', createdAt: at("2026-12-05T10:00:00Z") },
      { event: "failed", detail: '{"reason":"stalled_too_long"}', createdAt: at("2026-12-06T10:00:00Z") },
      { event: "failed", detail: "not json", createdAt: at("2026-12-07T10:00:00Z") },
    ]);
    expect(r.lastAutoRetryAt).toEqual(at("2026-12-05T10:00:00Z"));
    expect(r.lastRetriedAt).toBeNull();
  });
});

describe("laterOf / timeAgo", () => {
  it("picks the later time and copes with missing ones", () => {
    expect(laterOf(at("2026-12-01T00:00:00Z"), at("2026-12-02T00:00:00Z"))).toEqual(at("2026-12-02T00:00:00Z"));
    expect(laterOf(null, at("2026-12-02T00:00:00Z"))).toEqual(at("2026-12-02T00:00:00Z"));
    expect(laterOf(undefined, null)).toBeNull();
  });

  it("reads as minutes, hours, then days", () => {
    const now = at("2026-12-23T12:00:00Z").getTime();
    expect(timeAgo("2026-12-23T11:59:40Z", now)).toBe("just now");
    expect(timeAgo("2026-12-23T11:40:00Z", now)).toBe("20m ago");
    expect(timeAgo("2026-12-23T07:00:00Z", now)).toBe("5h ago");
    expect(timeAgo("2026-12-20T12:00:00Z", now)).toBe("3d ago");
  });
});
