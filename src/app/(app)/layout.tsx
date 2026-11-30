import { AppHeader } from "@/components/app-header";
import { requireUser } from "@/server/session";
import { digestCount, freshCount, person } from "@/server/feed";
import { signOut } from "@/auth";
import { aiConfigured, env } from "@/lib/env";
import { UpdateStrip } from "@/components/update/update-strip";
import { getRunStatus } from "@/server/run-status";
import { reactionHistory } from "@/server/social";
import { ViewerProvider } from "@/components/viewer-context";
import { ReactionHistoryProvider } from "@/components/reactions/reaction-history";
import { Welcome } from "@/components/welcome/welcome";
import { welcomeData } from "@/server/welcome";
import { unreadNotificationCount } from "@/server/notifications";

async function signOutAction() {
  "use server";
  await signOut({ redirectTo: "/signin" });
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [count, run, history, feedCount, welcome, unread] = await Promise.all([
    digestCount(user.id),
    getRunStatus(),
    reactionHistory(user.id),
    freshCount(user.id),
    welcomeData(user),
    unreadNotificationCount(user.id),
  ]);
  return (
    <ViewerProvider id={user.id} isAdmin={user.role === "ADMIN"}>
      <ReactionHistoryProvider initial={history}>
      <AppHeader viewer={person(user)} digestCount={count} feedCount={feedCount} notificationCount={unread} signOutAction={signOutAction} aiAvailable={aiConfigured()} demo={env.demoMode} />
      <UpdateStrip initial={run} />
      <main className="mx-auto max-w-2xl px-4 pt-3 pb-24 sm:px-5">{children}</main>
      {/* First login: walks people through Flingi before anything about them shares. Settings can replay it. */}
      <Welcome data={welcome} autoOpen={!user.welcomedAt && !user.isDemo} />
      </ReactionHistoryProvider>
    </ViewerProvider>
  );
}
