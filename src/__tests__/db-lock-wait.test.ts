import path from "node:path";
import { describe, it, expect } from "vitest";
import { sqliteFile } from "@/lib/db";

describe("sqliteFile (Prisma 7 driver adapter)", () => {
  it("opens the file a Prisma 5 URL named", () => {
    expect(sqliteFile("file:/app/data/lexarr.db")).toBe("/app/data/lexarr.db");
  });

  it("drops Prisma 5 query parameters instead of reading them as part of the name", () => {
    expect(sqliteFile("file:/app/data/lexarr.db?socket_timeout=15")).toBe("/app/data/lexarr.db");
    expect(sqliteFile("file:/tmp/x.db?connection_limit=1&socket_timeout=30")).toBe("/tmp/x.db");
  });

  it("takes a relative path from prisma/, as Prisma 5 did", () => {
    expect(sqliteFile("file:./dev.db")).toBe(path.resolve(process.cwd(), "prisma", "dev.db"));
    expect(sqliteFile(undefined)).toBe(path.resolve(process.cwd(), "prisma", "dev.db"));
  });
});
