import { NextRequest, NextResponse } from "next/server";
import { checkSingleRequest } from "@/lib/status-checker";
import { log } from "@/lib/log";
import { env } from "@/lib/env";
import { verifyWebhookToken, webhookTokenFrom } from "@/lib/webhook-auth";

/**
 * Sonarr webhook receiver.
 * Configure in Sonarr: Settings → Connect → Webhook
 * URL: http://your-server-ip:5056/api/webhooks/sonarr -- put LEXARR_WEBHOOK_SECRET in
 * the connection's Password field (HTTP Basic auth; Username is ignored).
 * The older ?token=YOUR_SECRET form still works but leaks into URLs/logs.
 * Events: On Import, On Upgrade
 *
 * Idempotency: idempotent — delegates to `checkSingleRequest()`, a
 * state-reconciling update. Duplicate POSTs from Sonarr retries
 * converge on the same row state.
 */
export async function POST(req: NextRequest) {
  const token = webhookTokenFrom(req);
  if (!verifyWebhookToken(env().LEXARR_WEBHOOK_SECRET, token)) {
    return NextResponse.json({ error: "Invalid token" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const eventType = body.eventType;

    if (!["Download", "EpisodeFileImported", "Upgrade"].includes(eventType)) {
      return NextResponse.json({ ok: true, skipped: eventType });
    }

    const seriesId = body.series?.id;
    if (!seriesId) {
      return NextResponse.json({ ok: true, skipped: "no series id" });
    }

    const updated = await checkSingleRequest("tv", seriesId);
    return NextResponse.json({ ok: true, updated });
  } catch (err: unknown) {
    log.error("webhook.sonarr failed", { err });
    // The reason is in Lexarr's log; the caller only needs to know it failed.
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
