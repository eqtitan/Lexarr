/**
 * Creating or refreshing the Lexarr account behind a Plex or Jellyfin
 * sign-in.
 *
 * User.name is unique (it's the login name for Lexarr accounts), but a
 * Plex or Jellyfin display name can be anything -- including the name of
 * an existing Lexarr account. Writing it blindly failed the sign-in with
 * a unique-constraint error and no explanation. Instead the SSO user gets
 * the first free name of "bob", "bob (Jellyfin)", "bob (Jellyfin) 2", ...
 * The existing account is never touched or linked: a matching name proves
 * nothing about who someone is.
 */
import type { Prisma, PrismaClient, User } from "@prisma/client";
import { prisma } from "@/lib/db";

export type SsoProvider = "plex" | "jellyfin";

export interface SsoProfile {
  /** Plex account id or Jellyfin user id. */
  externalId: string;
  name: string;
  email?: string | null;
  avatar?: string | null;
}

const LABEL: Record<SsoProvider, string> = { plex: "Plex", jellyfin: "Jellyfin" };

type Tx = Prisma.TransactionClient | PrismaClient;

/**
 * The first of `desired`, "desired (Plex)", "desired (Plex) 2", ... that no
 * other user holds. `selfId` is the user being updated, whose own current
 * name counts as free.
 */
export async function freeUserName(
  tx: Tx,
  desired: string,
  provider: SsoProvider,
  selfId?: string,
): Promise<string> {
  const base = (desired ?? "").trim() || `${LABEL[provider]} user`;
  const candidates = [base, `${base} (${LABEL[provider]})`];
  for (let n = 2; n <= 50; n++) candidates.push(`${base} (${LABEL[provider]}) ${n}`);
  for (const name of candidates) {
    const holder = await tx.user.findUnique({ where: { name }, select: { id: true } });
    if (!holder || holder.id === selfId) return name;
  }
  // 50 namesakes is not a real household; fall back to something unique.
  return `${base} (${LABEL[provider]} ${Date.now().toString(36)})`;
}

/**
 * Find the user linked to this Plex/Jellyfin account and refresh their
 * profile, or create them. The first real user becomes admin. count() and
 * the write run inside one transaction so two concurrent first sign-ins
 * can't both see count === 0 and both get admin -- see request.ts's
 * $transaction comment for why this is serializable on SQLite.
 *
 * Email is only written for Plex (Jellyfin has none) and only when no
 * other user already has it, since User.email is unique too.
 */
export async function upsertSsoUser(provider: SsoProvider, profile: SsoProfile): Promise<User> {
  const idField = provider === "plex" ? "plexId" : "jellyfinId";
  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: provider === "plex" ? { plexId: profile.externalId } : { jellyfinId: profile.externalId },
    });
    const name = await freeUserName(tx, profile.name, provider, existing?.id);
    const email = provider === "plex" ? await freeEmail(tx, profile.email, existing?.id) : undefined;

    if (existing) {
      return tx.user.update({
        where: { id: existing.id },
        data: {
          name,
          avatar: profile.avatar ?? null,
          ...(provider === "plex" ? { email: email ?? existing.email } : {}),
        },
      });
    }

    const userCount = await tx.user.count({ where: { id: { not: "system" } } });
    return tx.user.create({
      data: {
        [idField]: profile.externalId,
        name,
        email: email ?? null,
        avatar: profile.avatar ?? null,
        role: userCount === 0 ? "admin" : "user",
        autoApprove: userCount === 0,
      },
    });
  });
}

async function freeEmail(tx: Tx, email: string | null | undefined, selfId?: string): Promise<string | undefined> {
  if (!email) return undefined;
  const holder = await tx.user.findUnique({ where: { email }, select: { id: true } });
  return !holder || holder.id === selfId ? email : undefined;
}
