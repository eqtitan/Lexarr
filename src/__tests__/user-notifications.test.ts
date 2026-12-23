/**
 * The bell's notifications (services/user-notifications.ts) against a real
 * migrated SQLite DB.
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";

useTestDb();

const DAY = 24 * 60 * 60 * 1000;
let prisma: PrismaClient;
let svc: typeof import("@/lib/services/user-notifications");
let alice: string;
let bob: string;
let seq = 0;

beforeAll(async () => {
  prisma = await testPrisma();
  svc = await import("@/lib/services/user-notifications");
});

beforeEach(async () => {
  alice = (await prisma.user.create({ data: { name: `alice${seq++}` } })).id;
  bob = (await prisma.user.create({ data: { name: `bob${seq++}` } })).id;
});

async function request(userId: string, status: string, events: { event: string; daysAgo?: number }[], extra = {}) {
  const r = await prisma.request.create({
    data: { userId, mediaType: "movie", externalId: String(seq++), title: `T${seq}`, status, ...extra },
  });
  for (const e of events) {
    await prisma.pipelineEvent.create({
      data: { requestId: r.id, event: e.event, createdAt: new Date(Date.now() - (e.daysAgo ?? 0) * DAY) },
    });
  }
  return r;
}

describe("user notifications", () => {
  it("lists ready, not approved, not found and stuck requests, in plain words", async () => {
    const ready = await request(alice, "available", [{ event: "available" }], { availableAt: new Date() });
    const denied = await request(alice, "denied", [{ event: "denied" }], { adminNote: "Already on Netflix" });
    const failed = await request(alice, "failed", [{ event: "failed" }], { lastError: "Radarr 500: stack trace" });
    const stuck = await request(alice, "stalled", [{ event: "stalled" }]);

    const list = await svc.listUserNotifications(alice, { watchInJellyfin: true });
    const byId = Object.fromEntries(list.map((n) => [n.requestId, n]));

    expect(byId[ready.id]).toMatchObject({ id: ready.id, kind: "available", message: "Movie is ready", href: `/api/watch/${ready.id}` });
    expect(byId[denied.id]).toMatchObject({ kind: "denied", message: "Not approved: Already on Netflix", href: `/requests?open=${denied.id}` });
    expect(byId[failed.id].message).not.toMatch(/Radarr|stack/);
    expect(byId[stuck.id]).toMatchObject({ kind: "stalled" });
  });

  it("opens My Requests for a ready title when there's no Jellyfin", async () => {
    const ready = await request(alice, "available", [], { availableAt: new Date() });
    const [n] = await svc.listUserNotifications(alice, { watchInJellyfin: false });
    expect(n.href).toBe(`/requests?open=${ready.id}`);
  });

  it("shows a request once, as what it is now (stuck, then arrived: ready only)", async () => {
    const r = await request(alice, "available", [{ event: "stalled", daysAgo: 2 }, { event: "available" }], {
      availableAt: new Date(),
    });
    const list = await svc.listUserNotifications(alice, { watchInJellyfin: false });
    expect(list.filter((n) => n.requestId === r.id).map((n) => n.kind)).toEqual(["available"]);
  });

  it("drops a stuck notice once the request moved on", async () => {
    await request(alice, "downloading", [{ event: "stalled", daysAgo: 1 }, { event: "downloading" }]);
    expect(await svc.listUserNotifications(alice, { watchInJellyfin: false })).toEqual([]);
  });

  it("leaves out other people's requests and anything older than a week", async () => {
    await request(bob, "available", [], { availableAt: new Date() });
    await request(alice, "failed", [{ event: "failed", daysAgo: 8 }]);
    expect(await svc.listUserNotifications(alice, { watchInJellyfin: false })).toEqual([]);
  });
});
