/**
 * A user cancelling their own request (services/cancel-own.ts and
 * DELETE /api/requests/[id]) against a real migrated SQLite DB.
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { NextRequest } from "next/server";

useTestDb();

let session: unknown = null;
vi.mock("@/lib/auth/config", () => ({ auth: vi.fn(async () => session) }));
const notify = vi.fn();
vi.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));
vi.mock("@/lib/arr/router", () => ({ routeToArr: vi.fn() }));

let prisma: PrismaClient;
let alice: string;
let bob: string;
let seq = 0;

beforeAll(async () => {
  prisma = await testPrisma();
});

beforeEach(async () => {
  vi.clearAllMocks();
  alice = (await prisma.user.create({ data: { name: `alice${seq++}` } })).id;
  bob = (await prisma.user.create({ data: { name: `bob${seq++}` } })).id;
  session = { user: { id: alice, name: "alice", role: "user" } };
});

const make = (data: { userId?: string; status: string; arrId?: number; mediaType?: string; externalId2?: string }) =>
  prisma.request.create({
    data: {
      userId: data.userId ?? alice,
      mediaType: data.mediaType ?? "movie",
      externalId: String(seq++),
      title: "Dune",
      status: data.status,
      arrId: data.arrId,
      externalId2: data.externalId2,
    },
  });

async function del(id: string) {
  const { DELETE } = await import("@/app/api/requests/[id]/route");
  const req = { headers: new Headers() } as unknown as NextRequest;
  return DELETE(req, { params: Promise.resolve({ id }) });
}

describe("cancel your own request", () => {
  it("cancels one waiting for approval, records who did it, and tells the admins", async () => {
    const r = await make({ status: "pending" });
    const res = await del(r.id);
    expect(res.status).toBe(200);
    expect(await prisma.request.findUnique({ where: { id: r.id } })).toMatchObject({
      status: "cancelled",
      adminNote: "Cancelled by the requester",
    });
    const ev = await prisma.pipelineEvent.findFirst({ where: { requestId: r.id, event: "cancelled" } });
    expect(JSON.parse(ev!.detail!)).toEqual({ by: "requester" });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ event: "cancelled", user: "alice" }));
  });

  it("cancels a failed one that never reached an app", async () => {
    const r = await make({ status: "failed" });
    expect((await del(r.id)).status).toBe(200);
  });

  it("refuses once an app has it, and leaves it alone", async () => {
    const downloading = await make({ status: "downloading", arrId: 5 });
    const failedSent = await make({ status: "failed", arrId: 6 });
    const bookSent = await make({ status: "failed", mediaType: "book", externalId2: "OL1W" });
    const approved = await make({ status: "approved" });
    for (const r of [downloading, failedSent, bookSent, approved]) {
      const res = await del(r.id);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/only an admin/);
    }
    expect((await prisma.request.findUnique({ where: { id: downloading.id } }))?.status).toBe("downloading");
  });

  it("answers 404 for someone else's request", async () => {
    const r = await make({ userId: bob, status: "pending" });
    expect((await del(r.id)).status).toBe(404);
    expect((await prisma.request.findUnique({ where: { id: r.id } }))?.status).toBe("pending");
  });

  it("needs a signed-in user", async () => {
    session = null;
    const r = await make({ status: "pending" });
    expect((await del(r.id)).status).toBe(401);
  });

  it("marks which requests the list may offer to cancel", async () => {
    const mine = await make({ status: "pending" });
    const sent = await make({ status: "downloading", arrId: 9 });
    const { GET } = await import("@/app/api/requests/route");
    const { requests } = await (await GET()).json();
    const byId = Object.fromEntries(requests.map((r: { id: string; canCancel: boolean }) => [r.id, r.canCancel]));
    expect(byId[mine.id]).toBe(true);
    expect(byId[sent.id]).toBe(false);
  });

  it("an admin sees others' requests but is not offered to cancel them from My Requests", async () => {
    const r = await make({ userId: bob, status: "pending" });
    session = { user: { id: alice, name: "alice", role: "admin" } };
    const { GET } = await import("@/app/api/requests/route");
    const { requests } = await (await GET()).json();
    expect(requests.find((x: { id: string }) => x.id === r.id).canCancel).toBe(false);
  });
});
