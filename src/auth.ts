import NextAuth, { type NextAuthConfig } from "next-auth";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { avatarAfterSignIn } from "@/lib/avatars";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { reconcileOwnerSuggestions } from "@/server/publishing";
import { isAdminEmail } from "@/server/directory";
import { envDomains, usesEnvCredentials, workspaceForEmail } from "@/server/workspaces";

const demoMode = process.env.DEMO_MODE === "true";

/** A person may sign in when their email domain belongs to a workspace. */
export async function emailDomainAllowed(email: string | null | undefined): Promise<boolean> {
  return (await workspaceForEmail(email)) !== null;
}

const providers: NextAuthConfig["providers"] = [];

if (process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) {
  providers.push(
    Google({
      // "hd" limits the Google account chooser to the company workspace; the
      // signIn callback below enforces it server-side.
      // With a single company domain configured, Google's account chooser is limited to it.
      authorization: { params: { ...(envDomains().length === 1 ? { hd: envDomains()[0] } : {}), prompt: "select_account" } },
    }),
  );
}

if (demoMode) {
  providers.push(
    Credentials({
      id: "demo",
      name: "Demo account",
      credentials: { userId: { label: "User", type: "text" } },
      async authorize(credentials) {
        const userId = typeof credentials?.userId === "string" ? credentials.userId : null;
        if (!userId) return null;
        const user = await rootDb.user.findFirst({ where: { id: userId, isDemo: true } });
        return user ? { id: user.id, email: user.email, name: user.name } : null;
      },
    }),
  );
}

export const authConfig: NextAuthConfig = {
  providers,
  session: { strategy: "jwt", maxAge: 7 * 24 * 3600 },
  pages: { signIn: "/signin" },
  trustHost: true,
  callbacks: {
    async signIn({ account, profile, user }) {
      if (account?.provider === "demo") return demoMode;
      if (account?.provider === "google") {
        const email = profile?.email ?? user.email;
        if (!profile?.email_verified || !(await emailDomainAllowed(email))) return false;
        // Only Google Workspace accounts of the same company: a personal Google account registered to a work
        // address (it has no hd) would keep working after its owner left the company.
        const hd = (profile as { hd?: string }).hd?.toLowerCase();
        if (!hd || (await workspaceForEmail(`x@${hd}`)) !== (await workspaceForEmail(email))) return false;
        return true;
      }
      return false;
    },
    async jwt({ token, user, account }) {
      if (account?.provider === "google" && user?.email) {
        const email = user.email.toLowerCase();
        const workspaceId = await workspaceForEmail(email);
        if (!workspaceId) throw new Error("No workspace for this email domain");
        token.uid = await runInWorkspace(workspaceId, async () => {
          // In the environment-configured workspace ADMIN_EMAILS decides, both ways: someone taken off it stops being an
          // administrator at their next sign-in. Other workspaces keep the roles set when they were created.
          const role = (await usesEnvCredentials()) ? (isAdminEmail(email) ? "ADMIN" : "MEMBER") : undefined;
          const existing = await db.user.findUnique({ where: { email } });
          const dbUser = await db.user.upsert({
            where: { email },
            create: { email, name: user.name ?? email.split("@")[0], ...avatarAfterSignIn({ avatarUrl: null, avatarSource: null }, user.image), activatedAt: new Date(), role },
            // Fills a gap only: a directory or Slack photo outranks it (see src/lib/avatars.ts).
            update: { ...(existing ? avatarAfterSignIn(existing, user.image) : {}), activatedAt: existing?.activatedAt ?? new Date(), ...(role ? { role } : {}) },
          });
          // First sign-in: suggestions held back until now may return to automatic sharing.
          if (!existing?.activatedAt) await reconcileOwnerSuggestions(dbUser.id);
          return dbUser.id;
        });
        token.wid = workspaceId;
      } else if (account?.provider === "demo" && user?.id) {
        const demo = await rootDb.user.findUnique({ where: { id: user.id }, select: { workspaceId: true } });
        token.uid = user.id;
        token.wid = demo?.workspaceId;
      }
      return token;
    },
    async session({ session, token }) {
      if (token.uid && session.user) {
        session.user.id = token.uid as string;
        if (typeof token.wid === "string") session.user.workspaceId = token.wid;
      }
      return session;
    },
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
