/**
 * Health alerts (issue 5): post to admin notification channels when a
 * readiness check starts failing, and again when it recovers.
 *
 * Every HEALTH_ALERT_INTERVAL_MS the background timer in instrumentation.ts
 * reads the readiness report (src/lib/readiness.ts, the Admin → Readiness
 * page) and runs it through `step()`:
 *
 * - Only "fail" checks alert. "warn" checks (stalled requests, failures in
 *   the last week...) are a to-do list, not an outage.
 * - A check must fail CONFIRM_RUNS runs in a row before it alerts, and pass
 *   CONFIRM_RUNS runs in a row before "recovered" is sent, so a blip or a
 *   flapping service doesn't post on every run.
 * - At most one "failing" alert per check per COOLDOWN_MS. A check that
 *   recovers and fails again inside that window stays quiet; if it is still
 *   failing when the window ends, it alerts then.
 * - No "recovered" without an earlier "failing", so a suppressed failure
 *   never produces a stray recovery.
 *
 * The per-check memory lives in AppSetting (healthAlerts.state), so a
 * restart or deploy carries on where it left off instead of re-alerting.
 * LEXARR_HEALTH_ALERTS=0 (or false) turns the whole thing off.
 *
 * Limits: when Lexarr itself or its database is down nothing here runs;
 * the host-side stack-health script covers that case.
 */
import { env } from "@/lib/env";
import { log } from "@/lib/log";
import { getReadinessReport, type ReadinessCheck } from "@/lib/readiness";
import { getHealthAlertState, setHealthAlertState } from "@/lib/settings";
import { notifyHealth, type HealthAlert, type HealthAlertItem } from "@/lib/notifications";
import { publicOrigins } from "@/lib/public-origin";

export const HEALTH_ALERT_INTERVAL_MS = 5 * 60_000;
export const CONFIRM_RUNS = 2;
export const COOLDOWN_MS = 6 * 60 * 60_000;

export interface CheckMemory {
  /** Failing ("fail") on the latest run. */
  failing: boolean;
  /** Runs in a row in the current state. */
  streak: number;
  /** A "failing" alert went out and no "recovered" has followed yet. */
  alerted: boolean;
  /** When the last "failing" alert went out (ms). */
  lastAlertAt?: number;
}

export type AlertState = Record<string, CheckMemory>;

export function healthAlertsEnabled(e = env()): boolean {
  const v = (e.LEXARR_HEALTH_ALERTS ?? "").trim().toLowerCase();
  return v !== "0" && v !== "false" && v !== "off" && v !== "no";
}

/**
 * Readiness text never holds secrets by design, but alerts leave the server
 * (Discord, Slack...), so scrub anything shaped like a credential in a URL
 * or error message as a second line of defence.
 */
export function scrub(text: string): string {
  return text
    .replace(/\b(api[_-]?key|apikey|token|password|pass|secret)=([^&\s"']+)/gi, "$1=***")
    .replace(/(\/\/)[^/@\s:]+:[^/@\s]+@/g, "$1***@");
}

function toItem(c: ReadinessCheck): HealthAlertItem {
  return {
    id: c.id,
    group: c.group,
    label: c.label,
    status: c.status,
    detail: scrub(c.detail),
    fix: c.fix === undefined ? undefined : scrub(c.fix),
  };
}

/** Read stored memory defensively: anything malformed is forgotten. */
export function parseState(raw: Record<string, unknown>): AlertState {
  const out: AlertState = {};
  for (const [id, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    const m = v as Record<string, unknown>;
    if (typeof m.failing !== "boolean" || typeof m.streak !== "number" || typeof m.alerted !== "boolean") continue;
    out[id] = {
      failing: m.failing,
      streak: Math.max(0, Math.floor(m.streak)),
      alerted: m.alerted,
      lastAlertAt: typeof m.lastAlertAt === "number" ? m.lastAlertAt : undefined,
    };
  }
  return out;
}

/**
 * Pure: given the remembered state and this run's checks, return the next
 * state and what to send. Checks missing from this run keep their memory.
 */
export function step(
  prev: AlertState,
  checks: ReadinessCheck[],
  now: number,
): { next: AlertState; failing: HealthAlertItem[]; recovered: HealthAlertItem[] } {
  const next: AlertState = { ...prev };
  const failing: HealthAlertItem[] = [];
  const recovered: HealthAlertItem[] = [];

  for (const c of checks) {
    const isFail = c.status === "fail";
    const before = prev[c.id] ?? { failing: false, streak: 0, alerted: false };
    const m: CheckMemory = {
      ...before,
      failing: isFail,
      streak: before.failing === isFail ? before.streak + 1 : 1,
    };

    if (isFail && !m.alerted && m.streak >= CONFIRM_RUNS) {
      const cooling = m.lastAlertAt !== undefined && now - m.lastAlertAt < COOLDOWN_MS;
      if (!cooling) {
        m.alerted = true;
        m.lastAlertAt = now;
        failing.push(toItem(c));
      }
    } else if (!isFail && m.alerted && m.streak >= CONFIRM_RUNS) {
      m.alerted = false;
      recovered.push(toItem(c));
    }

    // Nothing worth remembering about a check that has always passed.
    if (!m.failing && !m.alerted && m.lastAlertAt === undefined) delete next[c.id];
    else next[c.id] = m;
  }
  return { next, failing, recovered };
}

export function readinessUrl(): string | undefined {
  try {
    const origin = publicOrigins()[0];
    return origin ? `${origin}/admin/readiness` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One run: read the report, update memory, send what changed. Never throws.
 * Memory is saved before sending, so a slow or failing webhook can't cause
 * the same alert to be sent twice.
 */
export async function runHealthAlerts(now = Date.now()): Promise<{ failing: number; recovered: number; delivered: number } | null> {
  if (!healthAlertsEnabled()) return null;
  try {
    const report = await getReadinessReport();
    const prev = parseState(await getHealthAlertState());
    const { next, failing, recovered } = step(prev, report.checks, now);
    await setHealthAlertState(next as unknown as Record<string, unknown>);
    if (failing.length === 0 && recovered.length === 0) return { failing: 0, recovered: 0, delivered: 0 };

    const alert: HealthAlert = { failing, recovered, readinessUrl: readinessUrl() };
    const delivered = await notifyHealth(alert);
    log.info("health-alerts sent", {
      failing: failing.map((f) => f.id),
      recovered: recovered.map((r) => r.id),
      channels: delivered,
    });
    return { failing: failing.length, recovered: recovered.length, delivered };
  } catch (err: unknown) {
    log.warn("health-alerts run skipped", { err });
    return null;
  }
}

/** Sample alert for the channel's "Test health alert" button. */
export function sampleHealthAlert(): HealthAlert {
  return {
    test: true,
    readinessUrl: readinessUrl(),
    failing: [
      {
        id: "sample",
        group: "Backups",
        label: "Nightly backup",
        status: "fail",
        detail: "Last backup 3 days ago (sample)",
        fix: "This is a test message; nothing is wrong.",
      },
    ],
    recovered: [],
  };
}
