/**
 * Encrypts secrets Lexarr stores in its database (API keys saved in the
 * app), so a copied lexarr.db or a backup doesn't hand them out.
 *
 * AES-256-GCM with a key derived from NEXTAUTH_SECRET. If NEXTAUTH_SECRET
 * changes, stored secrets can't be read any more: open() throws, and the
 * admin is asked to enter them again. Nothing else breaks.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

const PREFIX = "v1:";

function key(): Buffer {
  const secret = env().NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET is not set");
  return createHash("sha256").update(`lexarr-app-settings:${secret}`).digest();
}

/** Encrypt a secret for storage. */
export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** Decrypt a stored secret. Throws when it can't be read (wrong key, damaged). */
export function open(sealed: string): string {
  if (!sealed.startsWith(PREFIX)) throw new Error("not a sealed value");
  const raw = Buffer.from(sealed.slice(PREFIX.length), "base64");
  if (raw.length < 29) throw new Error("sealed value too short");
  const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}
