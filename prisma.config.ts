import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "prisma/config";

/**
 * Prisma CLI settings. Prisma 7 moved the database URL here from
 * schema.prisma and stopped reading .env by itself, so a local .env is
 * loaded here (as Prisma 5 did); in the container DATABASE_URL is already
 * set. `prisma generate` needs no database, so a missing URL is fine there.
 */
if (!process.env.DATABASE_URL && fs.existsSync(".env")) process.loadEnvFile(".env");

/** A relative SQLite path is taken from prisma/, as Prisma 5 did and as
 *  src/lib/db.ts does, so the CLI and the app open the same file. Query
 *  parameters (Prisma 5's ?socket_timeout=…) are dropped. */
function databaseUrl(url: string | undefined): string {
  if (!url?.startsWith("file:")) return url ?? "";
  const file = url.slice("file:".length).replace(/\?.*$/, "");
  return `file:${path.isAbsolute(file) ? file : path.resolve("prisma", file)}`;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: databaseUrl(process.env.DATABASE_URL) },
});
