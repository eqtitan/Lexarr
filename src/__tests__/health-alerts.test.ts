/**
 * Health alerts (issue 5): the alert rules in step(), stored-state parsing,
 * secret scrubbing, the kill switch, and one full run with the readiness
 * report, settings store and notifier mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReadinessCheck } from "@/lib/readiness";

vi.mock("@/lib/readiness", () => ({ getReadinessReport: vi.fn() }));
vi.mock("@/lib/settings", () => ({
  getHealthAlertState: vi.fn(),
  setHealthAlertState: vi.fn(),
}));
vi.mock("@/lib/notifications", () => ({ notifyHealth: vi.fn() }));
vi.mock("@/lib/public-origin", () => ({ publicOrigins: vi.fn(() => ["https://lexarr.example"]) }));

import {
  step,
  parseState,
  scrub,
  healthAlertsEnabled,
  runHealthAlerts,
  sampleHealthAlert,
  COOLDOWN_MS,
  HEALTH_ALERT_INTERVAL_MS,
  type AlertState,
} from "@/lib/health-alerts";
import { getReadinessReport } from "@/lib/readiness";
import { getHealthAlertState, setHealthAlertState } from "@/lib/settings";
import { notifyHealth } from "@/lib/notifications";
import type { Env } from "@/lib/env";

const RUN = HEALTH_ALERT_INTERVAL_MS;

function check(id: string, status: ReadinessCheck["status"], detail = "something"): ReadinessCheck {
  return { id, group: "Services", label: id, status, detail, fix: status === "ok" ? undefined : "do the fix" };
}

/** Feed a sequence of statuses for one check through step(), one run apart. */
function run(statuses: ReadinessCheck["status"][], start: AlertState = {}, t0 = 1_000_000) {
  let state = start;
  const events: string[] = [];
  statuses.forEach((s, i) => {
    const r = step(state, [check("svc-radarr", s)], t0 + i * RUN);
    state = r.next;
    if (r.failing.length) events.push(`${i}:failing`);
    if (r.recovered.length) events.push(`${i}:recovered`);
  });
  return { state, events };
}

describe("step(): when alerts go out", () => {
  it("a single failed run sends nothing", () => {
    expect(run(["fail"]).events).toEqual([]);
  });

  it("two failed runs in a row send one failing alert, and no more while it stays down", () => {
    expect(run(["fail", "fail", "fail", "fail"]).events).toEqual(["1:failing"]);
  });

  it("a blip (fail, ok, fail, ok) never alerts", () => {
    expect(run(["fail", "ok", "fail", "ok", "fail", "ok"]).events).toEqual([]);
  });

  it("recovery needs two passing runs, then sends one recovered message", () => {
    expect(run(["fail", "fail", "ok", "ok", "ok"]).events).toEqual(["1:failing", "3:recovered"]);
  });

  it("one passing run while alerted doesn't send recovered (flapping)", () => {
    expect(run(["fail", "fail", "ok", "fail", "fail"]).events).toEqual(["1:failing"]);
  });

  it("warn counts as not failing: fail → warn recovers", () => {
    const { events } = run(["fail", "fail", "warn", "warn"]);
    expect(events).toEqual(["1:failing", "3:recovered"]);
  });

  it("warn on its own never alerts", () => {
    expect(run(["warn", "warn", "warn"]).events).toEqual([]);
  });

  it("a re-failure inside the 6-hour cooldown stays quiet, and alerts once the cooldown ends if still failing", () => {
    // fail,fail (alert at run 1) → ok,ok (recovered at run 3) → fails again from run 4.
    const quietRuns = Math.ceil(COOLDOWN_MS / RUN);
    const statuses: ReadinessCheck["status"][] = ["fail", "fail", "ok", "ok", ...Array(quietRuns).fill("fail")];
    const { events } = run(statuses);
    const failingRuns = events.filter((e) => e.endsWith(":failing")).map((e) => Number(e.split(":")[0]));
    expect(events).toContain("3:recovered");
    expect(failingRuns).toHaveLength(2);
    // The second alert comes no sooner than 6 hours after the first.
    expect((failingRuns[1] - failingRuns[0]) * RUN).toBeGreaterThanOrEqual(COOLDOWN_MS);
    // And no recovered message for the suppressed stretch.
    expect(events.filter((e) => e.endsWith(":recovered"))).toHaveLength(1);
  });

  it("a suppressed failure that recovers sends no stray recovered message", () => {
    const { events } = run(["fail", "fail", "ok", "ok", "fail", "fail", "ok", "ok"]);
    expect(events).toEqual(["1:failing", "3:recovered"]);
  });

  it("several checks failing together are reported in one run", () => {
    const checks = [check("svc-radarr", "fail"), check("svc-sonarr", "fail"), check("csp", "ok")];
    const first = step({}, checks, 0);
    const second = step(first.next, checks, RUN);
    expect(second.failing.map((f) => f.id)).toEqual(["svc-radarr", "svc-sonarr"]);
  });

  it("checks missing from a run keep their memory", () => {
    const { state } = run(["fail", "fail"]);
    const r = step(state, [check("csp", "ok")], 10 * RUN);
    expect(r.next["svc-radarr"]?.alerted).toBe(true);
  });

  it("doesn't remember checks that have only ever passed", () => {
    const r = step({}, [check("csp", "ok"), check("svc-radarr", "ok")], 0);
    expect(r.next).toEqual({});
  });

  it("carries the check's detail and fix into the alert", () => {
    const { state } = run(["fail"]);
    const r = step(state, [check("svc-radarr", "fail", "Not reachable: timed out")], 5 * RUN);
    expect(r.failing[0]).toMatchObject({ label: "svc-radarr", detail: "Not reachable: timed out", fix: "do the fix", status: "fail" });
  });
});

describe("restart safety", () => {
  it("state saved and read back (JSON round trip) doesn't re-alert an alerted check", () => {
    const { state } = run(["fail", "fail"]);
    const restored = parseState(JSON.parse(JSON.stringify(state)));
    const r = step(restored, [check("svc-radarr", "fail")], 50 * RUN);
    expect(r.failing).toEqual([]);
  });

  it("parseState drops malformed entries", () => {
    const parsed = parseState({
      good: { failing: true, streak: 3, alerted: true, lastAlertAt: 5 },
      noFlags: { streak: 1 },
      notObject: "x",
      badStreak: { failing: true, streak: "2", alerted: false },
    });
    expect(Object.keys(parsed)).toEqual(["good"]);
    expect(parsed.good).toEqual({ failing: true, streak: 3, alerted: true, lastAlertAt: 5 });
  });
});

describe("scrub()", () => {
  it("masks credentials in query strings and URLs", () => {
    expect(scrub("GET /api?apikey=abc123&x=1 failed")).toBe("GET /api?apikey=***&x=1 failed");
    expect(scrub("api_key=zz token=tt password=pp")).toBe("api_key=*** token=*** password=***");
    expect(scrub("http://user:hunter2@host:8080/x")).toBe("http://***@host:8080/x");
  });

  it("leaves ordinary text alone", () => {
    expect(scrub("Not reachable: timed out")).toBe("Not reachable: timed out");
  });

  it("is applied to alerts", () => {
    const { state } = run(["fail"]);
    const r = step(state, [check("svc-radarr", "fail", "fetch http://h/?apikey=SECRET failed")], RUN * 2);
    expect(JSON.stringify(r.failing)).not.toContain("SECRET");
  });
});

describe("healthAlertsEnabled()", () => {
  const e = (v?: string) => ({ LEXARR_HEALTH_ALERTS: v }) as unknown as Env;
  it("is on by default", () => {
    expect(healthAlertsEnabled(e(undefined))).toBe(true);
    expect(healthAlertsEnabled(e(""))).toBe(true);
    expect(healthAlertsEnabled(e("1"))).toBe(true);
  });
  it("is off for 0 / false / off / no", () => {
    for (const v of ["0", "false", "FALSE", " off ", "no"]) expect(healthAlertsEnabled(e(v))).toBe(false);
  });
});

describe("runHealthAlerts()", () => {
  beforeEach(() => {
    vi.mocked(getReadinessReport).mockReset();
    vi.mocked(getHealthAlertState).mockReset();
    vi.mocked(setHealthAlertState).mockReset();
    vi.mocked(notifyHealth).mockReset();
    delete process.env.LEXARR_HEALTH_ALERTS;
  });

  function report(checks: ReadinessCheck[]) {
    return { status: "fail" as const, checks, generatedAt: "now" };
  }

  it("sends nothing on a first failure, saves state", async () => {
    vi.mocked(getReadinessReport).mockResolvedValue(report([check("svc-radarr", "fail")]));
    vi.mocked(getHealthAlertState).mockResolvedValue({});
    const r = await runHealthAlerts(0);
    expect(r).toEqual({ failing: 0, recovered: 0, delivered: 0 });
    expect(notifyHealth).not.toHaveBeenCalled();
    expect(setHealthAlertState).toHaveBeenCalledWith({ "svc-radarr": { failing: true, streak: 1, alerted: false } });
  });

  it("sends on the confirming run, saving state before sending, with the readiness link", async () => {
    const order: string[] = [];
    vi.mocked(getReadinessReport).mockResolvedValue(report([check("svc-radarr", "fail")]));
    vi.mocked(getHealthAlertState).mockResolvedValue({ "svc-radarr": { failing: true, streak: 1, alerted: false } });
    vi.mocked(setHealthAlertState).mockImplementation(async () => void order.push("save"));
    vi.mocked(notifyHealth).mockImplementation(async () => {
      order.push("send");
      return 1;
    });
    const r = await runHealthAlerts(RUN);
    expect(r).toEqual({ failing: 1, recovered: 0, delivered: 1 });
    expect(order).toEqual(["save", "send"]);
    const alert = vi.mocked(notifyHealth).mock.calls[0][0];
    expect(alert.readinessUrl).toBe("https://lexarr.example/admin/readiness");
    expect(alert.failing[0].id).toBe("svc-radarr");
  });

  it("does nothing when switched off", async () => {
    process.env.LEXARR_HEALTH_ALERTS = "0";
    expect(await runHealthAlerts(0)).toBeNull();
    expect(getReadinessReport).not.toHaveBeenCalled();
    expect(setHealthAlertState).not.toHaveBeenCalled();
    expect(notifyHealth).not.toHaveBeenCalled();
  });

  it("never throws when the report fails (e.g. database down)", async () => {
    vi.mocked(getReadinessReport).mockRejectedValue(new Error("db down"));
    await expect(runHealthAlerts(0)).resolves.toBeNull();
    expect(notifyHealth).not.toHaveBeenCalled();
  });
});

describe("sampleHealthAlert()", () => {
  it("is marked as a test and has one failing item", () => {
    const s = sampleHealthAlert();
    expect(s.test).toBe(true);
    expect(s.failing).toHaveLength(1);
    expect(s.recovered).toHaveLength(0);
  });
});
