/**
 * Notification system for Lexarr.
 * Sends webhook notifications to Discord, Slack, and generic webhook endpoints
 * when request pipeline events occur.
 */
import { prisma } from "./db";
import { log } from "@/lib/log";
import type { MediaType, PipelineEventType } from "@/types";

interface NotificationPayload {
  event: PipelineEventType;
  title: string;
  mediaType: MediaType;
  status: string;
  user: string;
  detail?: string;
  posterUrl?: string;
}

const EVENT_LABELS: Record<string, string> = {
  submitted: "New Request",
  approved: "Request Approved",
  denied: "Request Denied",
  sent_to_arr: "Sent to Service",
  downloading: "Downloading",
  available: "Now Available",
  failed: "Request Failed",
  stalled: "Download Stalled",
  retried: "Request Retried",
  cancelled: "Request Cancelled",
};

const MEDIA_EMOJI: Record<string, string> = {
  movie: "🎬",
  tv: "📺",
  music: "🎵",
  book: "📚",
};

function buildDiscordEmbed(payload: NotificationPayload) {
  const colorMap: Record<string, number> = {
    submitted: 0x3498db, // blue
    approved: 0x2ecc71, // green
    denied: 0xe74c3c, // red
    sent_to_arr: 0x9b59b6, // purple
    downloading: 0xf39c12, // orange
    available: 0x27ae60, // dark green
    failed: 0xe74c3c, // red
    stalled: 0xe67e22, // dark orange
    retried: 0x3498db, // blue
    cancelled: 0x95a5a6, // gray
  };

  return {
    embeds: [
      {
        title: `${MEDIA_EMOJI[payload.mediaType] || ""} ${EVENT_LABELS[payload.event] || payload.event}`,
        description: `**${payload.title}**`,
        color: colorMap[payload.event] || 0x95a5a6,
        fields: [
          { name: "Type", value: payload.mediaType, inline: true },
          { name: "Status", value: payload.status, inline: true },
          { name: "User", value: payload.user, inline: true },
          ...(payload.detail
            ? [{ name: "Detail", value: payload.detail.slice(0, 200) }]
            : []),
        ],
        thumbnail: payload.posterUrl ? { url: payload.posterUrl } : undefined,
        timestamp: new Date().toISOString(),
        footer: { text: "Lexarr" },
      },
    ],
  };
}

function buildSlackPayload(payload: NotificationPayload) {
  return {
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `${MEDIA_EMOJI[payload.mediaType] || ""} ${EVENT_LABELS[payload.event] || payload.event}`,
        },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: `*Title:*\n${payload.title}` },
          { type: "mrkdwn", text: `*Type:*\n${payload.mediaType}` },
          { type: "mrkdwn", text: `*Status:*\n${payload.status}` },
          { type: "mrkdwn", text: `*User:*\n${payload.user}` },
        ],
      },
      ...(payload.detail
        ? [
            {
              type: "section",
              text: {
                type: "mrkdwn",
                text: `*Detail:* ${payload.detail.slice(0, 200)}`,
              },
            },
          ]
        : []),
    ],
  };
}

function buildGenericPayload(payload: NotificationPayload) {
  return {
    event: payload.event,
    title: payload.title,
    mediaType: payload.mediaType,
    status: payload.status,
    user: payload.user,
    detail: payload.detail,
    posterUrl: payload.posterUrl,
    timestamp: new Date().toISOString(),
    source: "lexarr",
  };
}

async function sendWebhook(
  url: string,
  type: string,
  payload: NotificationPayload,
): Promise<boolean> {
  try {
    let body: Record<string, unknown>;
    switch (type) {
      case "discord":
        body = buildDiscordEmbed(payload);
        break;
      case "slack":
        body = buildSlackPayload(payload);
        break;
      default:
        body = buildGenericPayload(payload);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    clearTimeout(timeout);
    return res.ok || res.status === 204;
  } catch (err) {
    log.error("notifications.webhook failed", { channelType: type, err });
    return false;
  }
}

/**
 * Send notifications for a pipeline event.
 * Fires and forgets — never throws or blocks the request pipeline.
 */
export async function notify(payload: NotificationPayload): Promise<void> {
  try {
    const channels = await prisma.notificationChannel.findMany({
      where: { enabled: true },
    });

    if (channels.length === 0) return;

    const promises = channels
      .filter((ch) => channelWants(ch.events, payload.event))
      .map((ch) => sendWebhook(ch.webhookUrl, ch.type, payload));

    await Promise.allSettled(promises);
  } catch (err) {
    log.error("notifications: dispatch failed", { err });
    // Notifications must never break the main pipeline
  }
}

// ── Channel event lists ──────────────────────────────────────────────

/**
 * Health alerts are for admins: they say what is broken on the server and
 * how to fix it. A channel only gets them when its list names "health"
 * outright; "all" means every *request* event, so a channel set up for a
 * shared #requests room never starts receiving server alerts.
 */
export const HEALTH_EVENT = "health";

/** Every value a channel's comma-separated `events` list may hold. */
export const CHANNEL_EVENTS = [
  "all",
  "submitted",
  "approved",
  "denied",
  "sent_to_arr",
  "downloading",
  "available",
  "failed",
  "stalled",
  "retried",
  "cancelled",
  HEALTH_EVENT,
] as const;

function eventList(events: string): string[] {
  return events
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Does a channel with this `events` list want this event? */
export function channelWants(events: string, event: string): boolean {
  const list = eventList(events);
  if (event === HEALTH_EVENT) return list.includes(HEALTH_EVENT);
  return list.includes("all") || list.includes(event);
}

/**
 * Clean an `events` value from the API: known names only, no repeats,
 * "all" when nothing is left. Returns null when it holds an unknown name
 * or isn't a string, so the route can answer 400.
 */
export function normalizeEvents(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "all";
  if (typeof value !== "string" || value.length > 300) return null;
  const list = eventList(value);
  const known = new Set<string>(CHANNEL_EVENTS);
  if (list.some((e) => !known.has(e))) return null;
  const unique = [...new Set(list)];
  // Health on its own is a valid list (an admin-only alerts channel).
  return unique.length ? unique.join(",") : "all";
}

// ── Health alerts ────────────────────────────────────────────────────

/** One readiness check that started failing or recovered. */
export interface HealthAlertItem {
  id: string;
  group: string;
  label: string;
  /** "fail" for a new failure; "ok" or "warn" for a recovery. */
  status: string;
  detail: string;
  fix?: string;
}

export interface HealthAlert {
  failing: HealthAlertItem[];
  recovered: HealthAlertItem[];
  /** Link to the readiness page, when Lexarr knows its public address. */
  readinessUrl?: string;
  /** True for the "Test health alert" button. */
  test?: boolean;
}

/** Discord allows 25 fields per embed; Slack 50 blocks. Keep well under. */
const MAX_ITEMS = 10;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function itemText(item: HealthAlertItem, recovered: boolean): string {
  if (recovered) return clip(`Now ${item.status === "warn" ? "a warning" : "passing"}: ${item.detail}`, 900);
  return clip(item.fix ? `${item.detail}\nFix: ${item.fix}` : item.detail, 900);
}

function moreLine(items: HealthAlertItem[]): string | null {
  return items.length > MAX_ITEMS ? `…and ${items.length - MAX_ITEMS} more on the readiness page.` : null;
}

function alertTitle(alert: HealthAlert, kind: "failing" | "recovered"): string {
  const n = kind === "failing" ? alert.failing.length : alert.recovered.length;
  const prefix = alert.test ? "[Test] " : "";
  return kind === "failing"
    ? `${prefix}🔴 Lexarr: ${n} health check${n === 1 ? "" : "s"} failing`
    : `${prefix}✅ Lexarr: ${n} health check${n === 1 ? "" : "s"} recovered`;
}

export function buildHealthDiscord(alert: HealthAlert): Record<string, unknown> {
  const embeds = (["failing", "recovered"] as const)
    .filter((kind) => alert[kind].length > 0)
    .map((kind) => {
      const items = alert[kind];
      const more = moreLine(items);
      return {
        title: alertTitle(alert, kind),
        url: alert.readinessUrl,
        color: kind === "failing" ? 0xe74c3c : 0x27ae60,
        fields: items.slice(0, MAX_ITEMS).map((item) => ({
          name: clip(`${item.group} · ${item.label}`, 250),
          value: itemText(item, kind === "recovered"),
        })),
        description: more ?? undefined,
        timestamp: new Date().toISOString(),
        footer: { text: "Lexarr health alerts" },
      };
    });
  return { embeds };
}

export function buildHealthSlack(alert: HealthAlert): Record<string, unknown> {
  const blocks: Record<string, unknown>[] = [];
  for (const kind of ["failing", "recovered"] as const) {
    const items = alert[kind];
    if (items.length === 0) continue;
    blocks.push({ type: "header", text: { type: "plain_text", text: alertTitle(alert, kind) } });
    for (const item of items.slice(0, MAX_ITEMS)) {
      blocks.push({
        type: "section",
        text: { type: "mrkdwn", text: `*${clip(`${item.group} · ${item.label}`, 250)}*\n${itemText(item, kind === "recovered")}` },
      });
    }
    const more = moreLine(items);
    if (more) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: more }] });
  }
  if (alert.readinessUrl) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `<${alert.readinessUrl}|Open the readiness page>` }] });
  }
  return { blocks };
}

export function buildHealthGeneric(alert: HealthAlert): Record<string, unknown> {
  return {
    event: HEALTH_EVENT,
    test: alert.test === true,
    failing: alert.failing,
    recovered: alert.recovered,
    readinessUrl: alert.readinessUrl,
    timestamp: new Date().toISOString(),
    source: "lexarr",
  };
}

export function buildHealthBody(type: string, alert: HealthAlert): Record<string, unknown> {
  if (type === "discord") return buildHealthDiscord(alert);
  if (type === "slack") return buildHealthSlack(alert);
  return buildHealthGeneric(alert);
}

async function postJson(url: string, type: string, body: Record<string, unknown>): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 204) {
      log.warn("notifications.health webhook refused", { channelType: type, status: res.status });
      return false;
    }
    return true;
  } catch (err) {
    log.error("notifications.health webhook failed", { channelType: type, err });
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Post a health alert to every enabled channel that ticked "Health alerts".
 * Returns how many channels accepted it. Never throws.
 */
export async function notifyHealth(alert: HealthAlert): Promise<number> {
  if (alert.failing.length === 0 && alert.recovered.length === 0) return 0;
  try {
    const channels = await prisma.notificationChannel.findMany({ where: { enabled: true } });
    const wanted = channels.filter((ch) => channelWants(ch.events, HEALTH_EVENT));
    const results = await Promise.allSettled(
      wanted.map((ch) => postJson(ch.webhookUrl, ch.type, buildHealthBody(ch.type, alert))),
    );
    return results.filter((r) => r.status === "fulfilled" && r.value).length;
  } catch (err) {
    log.error("notifications: health dispatch failed", { err });
    return 0;
  }
}
