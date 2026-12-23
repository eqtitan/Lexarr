/**
 * Seasons through the request flow, against a real migrated SQLite DB:
 * stored on the request, and carried to Sonarr on an admin's approval.
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

useTestDb();

process.env.SONARR_API_KEY = "k";
process.env.ARR_HOST = "http://arr.test";
const routeToArr = vi.fn();
vi.mock("@/lib/arr/router", () => ({ routeToArr: (...a: unknown[]) => routeToArr(...a) }));
vi.mock("@/lib/notifications", () => ({ notify: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));

let prisma: PrismaClient;
let svc: typeof import("@/lib/services/request");
let admin: typeof import("@/lib/services/admin");
let userId: string;
let seq = 0;

beforeAll(async () => {
  prisma = await testPrisma();
  svc = await import("@/lib/services/request");
  admin = await import("@/lib/services/admin");
});
beforeEach(async () => {
  vi.clearAllMocks();
  routeToArr.mockResolvedValue({ arrId: 7 });
  userId = (await prisma.user.create({ data: { name: `u${seq++}` } })).id;
});

const ask = (seasons?: unknown) =>
  svc.createRequest({ userId, mediaType: "tv", externalId: String(1000 + seq++), title: "Severance", seasons });

describe("seasons in the request flow", () => {
  it("stores the chosen seasons and sends them on approval", async () => {
    const r = await ask([2, 1]);
    expect(r.ok).toBe(true);
    const row = await prisma.request.findFirstOrThrow({ where: { userId } });
    expect(row.seasons).toBe("[1,2]");

    await admin.approveRequest({ requestId: row.id, adminId: "a", adminName: "admin" });
    expect(routeToArr).toHaveBeenCalledWith(expect.objectContaining({ mediaType: "tv", seasons: [1, 2] }));
  });

  it("keeps a whole-series request whole: nothing stored, nothing sent", async () => {
    await ask();
    const row = await prisma.request.findFirstOrThrow({ where: { userId } });
    expect(row.seasons).toBeNull();
    await admin.approveRequest({ requestId: row.id, adminId: "a", adminName: "admin" });
    expect(routeToArr).toHaveBeenCalledWith(expect.objectContaining({ seasons: null }));
  });

  it("refuses seasons that aren't season numbers", async () => {
    expect(await ask(["one"])).toMatchObject({ ok: false, status: 400 });
  });

  it("ignores seasons on anything but a show", async () => {
    const r = await svc.createRequest({ userId, mediaType: "movie", externalId: "438631", title: "Dune", seasons: [1] });
    expect(r.ok).toBe(true);
    expect((await prisma.request.findFirstOrThrow({ where: { userId } })).seasons).toBeNull();
  });
});
