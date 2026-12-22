/**
 * A request for a media type whose *arr app this install doesn't use is
 * refused up front, with nothing written (src/lib/services/request.ts).
 */
import { useTestDb, testPrisma } from "../helpers/test-db";
import { describe, it, expect, afterEach } from "vitest";
import { createRequest } from "@/lib/services/request";

useTestDb();
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("createRequest without the matching *arr app", () => {
  it("refuses a TV request when Sonarr isn't set up", async () => {
    delete process.env.SONARR_API_KEY;
    const prisma = await testPrisma();
    const user = await prisma.user.create({ data: { name: "viewer" } });
    const res = await createRequest({ userId: user.id, mediaType: "tv", externalId: "1399", title: "Some Show" });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(res.ok ? "" : res.error).toMatch(/TV requests aren't set up/);
    expect(await prisma.request.count()).toBe(0);
  });
});
