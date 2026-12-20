import NextAuth from "next-auth";
import { log } from "@/lib/log";
import { env } from "@/lib/env";
import CredentialsProvider from "next-auth/providers/credentials";
import { prisma } from "@/lib/db";
import { authenticateJellyfin, isJellyfinEnabled } from "@/lib/auth/jellyfin";
import { getPlexUser, hasPlexServerAccess, isPlexEnabled } from "@/lib/auth/plex";
import { upsertSsoUser } from "@/lib/auth/sso-user";
import bcrypt from "bcryptjs";
import { clearFailures, isLockedOut, recordFailure } from "@/lib/login-lockout";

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
          // A plex.tv token only proves someone has *a* Plex account.
          // Only people who own or were shared the operator's server
          // (PLEX_SERVER_ID) get in.
          if (!(await hasPlexServerAccess(credentials.plexToken as string))) {
            log.warn("auth: Plex sign-in refused, account has no access to this Plex server", { plexId: plexUser.plexId });
            return null;
          }
          const user = await upsertSsoUser("plex", {
            externalId: plexUser.plexId,
            name: plexUser.name,
            email: plexUser.email,
            avatar: plexUser.avatar,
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
        if (!isJellyfinEnabled()) return null;
        if (!credentials?.username || !credentials?.password) return null;
        // Same per-account lockout as Lexarr accounts, kept separately (a
        // "jf:" prefix) so it also protects Jellyfin passwords from being
        // guessed through Lexarr.
        const lockName = `jf:${credentials.username as string}`;
        if (await isLockedOut(lockName)) {
          log.warn("auth: login refused, too many failures for this account", { provider: "jellyfin" });
          return null;
        }
        const jfUser = await authenticateJellyfin(
          credentials.username as string,
          credentials.password as string,
        );
        if (!jfUser) {
          await recordFailure(lockName);
          return null;
        }
        await clearFailures(lockName);

        if (!jfUser.jellyfinId || !jfUser.name) {
          log.warn("auth: Jellyfin answered without a user id or name", { provider: "jellyfin" });
          return null;
        }
        let user;
        try {
          user = await upsertSsoUser("jellyfin", {
            externalId: jfUser.jellyfinId,
            name: jfUser.name,
            avatar: jfUser.avatar,
          });
        } catch (err) {
          log.warn("auth: Jellyfin sign-in failed", { err });
          return null;
        }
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
