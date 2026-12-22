import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { env } from "./env";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// P-09: log Prisma's own errors + warnings so DB-level issues (constraint
// violations, connection problems, migration drift) land in stderr instead
// of going silently to the void. Queries/info are left off — they're noisy
// and the app-level structured logger in src/lib/log.ts covers what's
// actionable. In dev/test, enable `query` if you're debugging.
const prismaLog =
  process.env.NODE_ENV === "production" ? ["error", "warn"] : ["error", "warn"];

/** Seconds a write waits for SQLite's lock before failing. */
export const SQLITE_LOCK_WAIT_SECONDS = 15;

/**
 * The SQLite file a DATABASE_URL points at: "file:/app/data/lexarr.db" →
 * "/app/data/lexarr.db".
 * - Query parameters are dropped: Prisma 5 URLs could carry
 *   ?socket_timeout=…, which the driver would read as part of the file
 *   name. The lock wait is set on the driver instead (below).
 * - A relative path is taken from the prisma/ folder, as Prisma 5 did
 *   (it resolved them next to schema.prisma), so "file:./dev.db" still
 *   means prisma/dev.db. prisma.config.ts does the same for the CLI.
 */
export function sqliteFile(url: string | undefined): string {
  const file = (url?.trim() || "file:./dev.db").replace(/^file:/, "").replace(/\?.*$/, "");
  return path.isAbsolute(file) ? file : path.resolve(process.cwd(), "prisma", file);
}

/**
 * Prisma 7 talks to SQLite through better-sqlite3 (a driver adapter)
 * instead of its own engine. Two settings keep existing databases working
 * exactly as before:
 *
 * - timestampFormat "unixepoch-ms": Prisma 5 stored every DateTime as an
 *   integer (milliseconds). The adapter's default is ISO text, which would
 *   mix two formats in one column and break every date comparison
 *   ("updated before X") on rows written before the upgrade.
 * - timeout: how long a write waits for SQLite's lock. Prisma 5's default
 *   was about 5s, and when the poller, a webhook and an admin retry wrote
 *   at the same moment the loser failed with "Operations timed out" (four
 *   requests in production, 2026-04 to 2026-07). 15s fixed that.
 */
// Prisma 5's engine read DATABASE_URL from process.env itself; keep that as
// the fallback for callers (and tests) that stub env().
// eslint-disable-next-line no-restricted-syntax
const defaultUrl = () => env().DATABASE_URL || process.env.DATABASE_URL;

export function createPrismaClient(url: string | undefined = defaultUrl()): PrismaClient {
  const adapter = new PrismaBetterSqlite3(
    { url: sqliteFile(url), timeout: SQLITE_LOCK_WAIT_SECONDS * 1000 },
    { timestampFormat: "unixepoch-ms" },
  );
  return new PrismaClient({ adapter, log: prismaLog as ("error" | "warn" | "info" | "query")[] });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
