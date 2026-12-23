import NextAuth, { CredentialsSignin } from "next-auth";
import { log } from "@/lib/log";
import { env } from "@/lib/env";
import CredentialsProvider from "next-auth/providers/credentials";
import { prisma } from "@/lib/db";
import { authenticateJellyfin, JellyfinRejectedError, JellyfinUnreachableError } from "@/lib/auth/jellyfin";
import { getPlexUser, isPlexEnabled } from "@/lib/auth/plex";
import bcrypt from "bcryptjs";
import { clearFailures, isLockedOut, recordFailure } from "@/lib/login-lockout";

/** Jellyfin sign-in failed because Jellyfin didn't answer. The login page
 *  reads this code (it goes in the redirect URL, so it says nothing more). */
export const JELLYFIN_UNREACHABLE_CODE = "jellyfin_unreachable";
class JellyfinUnreachable extends CredentialsSignin {
  code = JELLYFIN_UNREACHABLE_CODE;
}
/** Jellyfin answered but refused the request itself (not the password). */
export const JELLYFIN_REJECTED_CODE = "jellyfin_rejected";
class JellyfinRejected extends CredentialsSignin {
  code = JELLYFIN_REJECTED_CODE;
}

/** `name`, or "name (Jellyfin)", "name (Jellyfin 2)", ... whichever no
 *  Lexarr account has yet. */
async function freeUserName(
  tx: Pick<typeof prisma, "user">,
  name: string,
): Promise<string> {
  const taken = async (n: string) => !!(await tx.user.findFirst({ where: { name: n }, select: { id: true } }));
  if (!(await taken(name))) return name;
  for (let i = 1; i < 50; i++) {
    const candidate = i === 1 ? `${name} (Jellyfin)` : `${name} (Jellyfin ${i})`;
    if (!(await taken(candidate))) return candidate;
  }
  return `${name} (Jellyfin ${Date.now()})`;
}

// Constant hash to compare against when no user/password row exists, so the
// "no such user" path takes roughly the same time as a real wrong-password
// check instead of short-circuiting — closes a username-enumeration timing
// oracle. The plaintext behind this hash is never used for anything else.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  "lexarr-dummy-password-for-constant-time-compare",
  10,
);

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    // Plex SSO — receives a Plex auth token from the pin flow
    CredentialsProvider({
      id: "plex",
      name: "Plex",
      credentials: {
        plexToken: { label: "Plex Token", type: "text" },
      },
      async authorize(credentials) {
        if (!isPlexEnabled() || !credentials?.plexToken) return null;
        try {
          const plexUser = await getPlexUser(credentials.plexToken as string);
          // First real user becomes admin. count() + upsert() run inside one
          // transaction so two concurrent first-logins can't both observe
          // count === 0 and both get granted admin — see request.ts's
          // $transaction comment for why this is serializable on SQLite.
          const user = await prisma.$transaction(async (tx) => {
            const userCount = await tx.user.count({
              where: { id: { not: "system" } },
            });
            return tx.user.upsert({
              where: { plexId: plexUser.plexId },
              update: {
                name: plexUser.name,
                email: plexUser.email,
                avatar: plexUser.avatar,
              },
              create: {
                plexId: plexUser.plexId,
                name: plexUser.name,
                email: plexUser.email,
                avatar: plexUser.avatar,
                role: userCount === 0 ? "admin" : "user",
                autoApprove: userCount === 0,
              },
            });
          });
          return {
            id: user.id,
            name: user.name,
            email: user.email,
            image: user.avatar,
            sessionVersion: user.sessionVersion,
          };
        } catch (err) {
          log.warn("auth: Plex sign-in failed", { err });
          return null;
        }
      },
    }),
    CredentialsProvider({
      id: "credentials",
      name: "Lexarr Account",
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.username || !credentials?.password) return null;
        // P-01: User.name is now @unique, so use findUnique for a deterministic
        // lookup. Credential input can be either username or email — try name
        // first, then email. Can't OR with findUnique, so two queries.
        const username = credentials.username as string;
        if (await isLockedOut(username)) {
          log.warn("auth: login refused, too many failures for this account", { provider: "credentials" });
          return null;
        }
        const user =
          (await prisma.user.findUnique({ where: { name: username } })) ??
          (await prisma.user.findUnique({ where: { email: username } }));
        // Always run a bcrypt compare, even for a nonexistent/OAuth-only
        // user, against a fixed dummy hash — otherwise this path returns
        // near-instantly while a real wrong-password check takes a bcrypt
        // round, letting a timing difference confirm whether a username
        // exists at all.
        const valid = await bcrypt.compare(
          credentials.password as string,
          user?.password ?? DUMMY_PASSWORD_HASH,
        );
        if (!user?.password || !valid) {
          await recordFailure(username);
          return null;
        }
        await clearFailures(username);
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.avatar,
          sessionVersion: user.sessionVersion,
        };
      },
    }),
    CredentialsProvider({
      id: "jellyfin",
      name: "Jellyfin",
      credentials: {
        username: { label: "Jellyfin Username", type: "text" },
        password: { label: "Jellyfin Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.username || !credentials?.password) return null;
        // AUTH_JELLYFIN_ENABLED=false used to hide only the button: the
        // provider still signed people in if they posted to it directly.
        if (env().AUTH_JELLYFIN_ENABLED === "false") {
          log.warn("auth: Jellyfin sign-in attempted while it's turned off");
          return null;
        }
        // Same per-account lockout as Lexarr accounts, kept separately (a
        // "jf:" prefix) so it also protects Jellyfin passwords from being
        // guessed through Lexarr.
        const lockName = `jf:${credentials.username as string}`;
        if (await isLockedOut(lockName)) {
          log.warn("auth: login refused, too many failures for this account", { provider: "jellyfin" });
          return null;
        }
        let jfUser: Awaited<ReturnType<typeof authenticateJellyfin>>;
        try {
          jfUser = await authenticateJellyfin(
            credentials.username as string,
            credentials.password as string,
          );
        } catch (err: unknown) {
          if (err instanceof JellyfinUnreachableError) {
            log.warn("auth: Jellyfin can't be reached", { err });
            // Tells the login page to say so, instead of "wrong password".
            // Not a failed attempt: the lockout counter is left alone.
            throw new JellyfinUnreachable();
          }
          if (err instanceof JellyfinRejectedError) {
            log.error("auth: Jellyfin turned down the sign-in request", { status: err.status });
            // Not the user's password either: no failed attempt counted.
            throw new JellyfinRejected();
          }
          throw err;
        }
        if (!jfUser) {
          await recordFailure(lockName);
          return null;
        }
        await clearFailures(lockName);

        // See the Plex provider above — count() + upsert() must be atomic.
        // Lexarr names are unique. A Jellyfin name that another Lexarr
        // account already has (a local "alice", or a Plex "alice") used to
        // fail the sign-in with a database error. It never takes over that
        // account: the Jellyfin user gets its own, under a free name.
        const user = await prisma.$transaction(async (tx) => {
          const existing = await tx.user.findUnique({ where: { jellyfinId: jfUser.jellyfinId } });
          if (existing) {
            // A linked Lexarr-password account keeps its name: it's what
            // that person types on the Lexarr tab.
            const nameFree =
              !existing.password &&
              jfUser.name !== existing.name &&
              !(await tx.user.findFirst({ where: { name: jfUser.name, id: { not: existing.id } }, select: { id: true } }));
            return tx.user.update({
              where: { id: existing.id },
              // Renamed in Jellyfin to a name someone else has: keep the old one.
              data: { avatar: jfUser.avatar, ...(nameFree ? { name: jfUser.name } : {}) },
            });
          }
          const userCount = await tx.user.count({
            where: { id: { not: "system" } },
          });
          return tx.user.create({
            data: {
              jellyfinId: jfUser.jellyfinId,
              name: await freeUserName(tx, jfUser.name),
              avatar: jfUser.avatar,
              role: userCount === 0 ? "admin" : "user",
              autoApprove: userCount === 0,
            },
          });
        });
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.avatar,
          sessionVersion: user.sessionVersion,
        };
      },
    }),
  ],
  pages: {
    signIn: "/login",
  },
  callbacks: {
    // Runs on every session read (JWT strategy). Returning null clears the
    // session cookie, i.e. signs the user out -- used to revoke sessions:
    // the user was deleted, or their sessionVersion was bumped (password
    // reset, role change) after this token was issued. Tokens from before
    // sessionVersion existed carry none and count as 0, matching the
    // column's default, so that rollout logged nobody out.
    async jwt({ token, user }) {
      if (user) {
        token.userId = user.id;
        token.sessionVersion = user.sessionVersion ?? 0;
        return token;
      }
      if (token.userId) {
        const current = await prisma.user.findUnique({
          where: { id: token.userId as string },
          select: { sessionVersion: true },
        });
        if (!current || current.sessionVersion !== (token.sessionVersion ?? 0)) {
          return null;
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (token.userId) {
        const dbUser = await prisma.user.findUnique({
          where: { id: token.userId as string },
        });
        if (dbUser) {
          session.user.id = dbUser.id;
          session.user.role = dbUser.role as "admin" | "user";
          session.user.autoApprove = dbUser.autoApprove;
        }
      }
      return session;
    },
  },
  session: { strategy: "jwt" },
  secret: env().NEXTAUTH_SECRET,
});
