/**
 * Health alerts in the notifier (issue 5): which channels get them, the
 * events-list validation, and the Discord / Slack / generic message shapes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { notificationChannel: { findMany: vi.fn() } },
}));

import {
  channelWants,
  normalizeEvents,
  notify,
  notifyHealth,
  buildHealthDiscord,
  buildHealthSlack,
  buildHealthGeneric,
  type HealthAlert,
  type HealthAlertItem,
} from "@/lib/notifications";
import { prisma } from "@/lib/db";

function item(id: string, extra: Partial<HealthAlertItem> = {}): HealthAlertItem {
  return { id, group: "Services", label: id, status: "fail", detail: `${id} is down`, fix: `restart ${id}`, ...extra };
}

describe("channelWants()", () => {
  it("'all' gets every request event but NOT health alerts", () => {
    expect(channelWants("all", "approved")).toBe(true);
    expect(channelWants("all", "failed")).toBe(true);
    expect(channelWants("all", "health")).toBe(false);
  });

  it("health alerts need 'health' named in the list", () => {
    expect(channelWants("all,health", "health")).toBe(true);
    expect(channelWants("health", "health")).toBe(true);
    expect(channelWants(" approved , health ", "health")).toBe(true);
  });

  it("a health-only channel gets no request events", () => {
    expect(channelWants("health", "approved")).toBe(false);
  });

  it("single-event lists keep working as before", () => {
    expect(channelWants("approved,failed", "failed")).toBe(true);
    expect(channelWants("approved", "failed")).toBe(false);
    expect(channelWants("all,health", "submitted")).toBe(true);
  });
});

describe("normalizeEvents()", () => {
  it("defaults empty values to 'all'", () => {
    expect(normalizeEvents(undefined)).toBe("all");
    expect(normalizeEvents("")).toBe("all");
    expect(normalizeEvents(null)).toBe("all");
    expect(normalizeEvents(" , ")).toBe("all");
  });

  it("trims and removes repeats", () => {
    expect(normalizeEvents(" all , health,health ")).toBe("all,health");
  });

  it("rejects unknown names and non-strings", () => {
    expect(normalizeEvents("all,bogus")).toBeNull();
    expect(normalizeEvents(42)).toBeNull();
    expect(normalizeEvents("x".repeat(301))).toBeNull();
  });
});

describe("message builders", () => {
  const alert: HealthAlert = {
    failing: [item("svc-radarr"), item("backup-age", { group: "Backups", label: "Nightly backup", fix: undefined })],
    recovered: [item("svc-sonarr", { status: "ok" })],
    readinessUrl: "https://lexarr.example/admin/readiness",
  };

  it("Discord: a red embed for failing and a green one for recovered", () => {
    const body = buildHealthDiscord(alert) as { embeds: Array<Record<string, unknown>> };
    expect(body.embeds).toHaveLength(2);
    const [fail, ok] = body.embeds;
    expect(fail.title).toBe("🔴 Lexarr: 2 health checks failing");
    expect(fail.color).toBe(0xe74c3c);
    expect(fail.url).toBe(alert.readinessUrl);
    expect(fail.fields).toEqual([
      { name: "Services · svc-radarr", value: "svc-radarr is down\nFix: restart svc-radarr" },
      { name: "Backups · Nightly backup", value: "backup-age is down" },
    ]);
    expect(ok.title).toBe("✅ Lexarr: 1 health check recovered");
    expect(ok.color).toBe(0x27ae60);
  });

  it("Discord: caps fields at 10 and says how many more", () => {
    const many: HealthAlert = { failing: Array.from({ length: 13 }, (_, i) => item(`c${i}`)), recovered: [] };
    const body = buildHealthDiscord(many) as { embeds: Array<{ fields: unknown[]; description?: string }> };
    expect(body.embeds[0].fields).toHaveLength(10);
    expect(body.embeds[0].description).toContain("3 more");
  });

  it("Discord: long text is clipped to fit field limits", () => {
    const long: HealthAlert = { failing: [item("x", { detail: "d".repeat(5000) })], recovered: [] };
    const body = buildHealthDiscord(long) as { embeds: Array<{ fields: Array<{ value: string }> }> };
    expect(body.embeds[0].fields[0].value.length).toBeLessThanOrEqual(900);
  });

  it("Slack: header per section, one block per check, link at the end", () => {
    const body = buildHealthSlack(alert) as { blocks: Array<Record<string, unknown>> };
    const types = body.blocks.map((b) => b.type);
    expect(types).toEqual(["header", "section", "section", "header", "section", "context"]);
    expect(JSON.stringify(body.blocks.at(-1))).toContain("https://lexarr.example/admin/readiness");
  });

  it("generic: structured JSON with event 'health'", () => {
    const body = buildHealthGeneric(alert);
    expect(body).toMatchObject({ event: "health", source: "lexarr", test: false });
    expect((body.failing as HealthAlertItem[]).map((f) => f.id)).toEqual(["svc-radarr", "backup-age"]);
    expect((body.recovered as HealthAlertItem[])[0].id).toBe("svc-sonarr");
  });

  it("test alerts are marked [Test]", () => {
    const body = buildHealthDiscord({ ...alert, test: true }) as { embeds: Array<{ title: string }> };
    expect(body.embeds[0].title.startsWith("[Test] ")).toBe(true);
  });
});

describe("delivery", () => {
  const originalFetch = global.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    global.fetch = fetchMock as unknown as typeof fetch;
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValue([
      { id: "a", type: "discord", webhookUrl: "https://hook/all", events: "all", enabled: true },
      { id: "b", type: "slack", webhookUrl: "https://hook/admin", events: "all,health", enabled: true },
      { id: "c", type: "webhook", webhookUrl: "https://hook/healthonly", events: "health", enabled: true },
    ] as never);
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("notifyHealth posts only to channels that ticked health alerts", async () => {
    const n = await notifyHealth({ failing: [item("svc-radarr")], recovered: [] });
    expect(n).toBe(2);
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls.sort()).toEqual(["https://hook/admin", "https://hook/healthonly"]);
  });

  it("notifyHealth sends nothing for an empty alert", async () => {
    expect(await notifyHealth({ failing: [], recovered: [] })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("notifyHealth counts a refused webhook as not delivered and doesn't throw", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 }).mockRejectedValueOnce(new Error("boom"));
    await expect(notifyHealth({ failing: [item("x")], recovered: [] })).resolves.toBe(0);
  });

  it("request events skip the health-only channel", async () => {
    await notify({ event: "approved", title: "Dune", mediaType: "movie", status: "approved", user: "sam" });
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls.sort()).toEqual(["https://hook/admin", "https://hook/all"]);
  });
});
