import { redirect } from "next/navigation";
import { signIn } from "@/auth";
import { rootDb } from "@/lib/db";
import { env } from "@/lib/env";
import { currentUser } from "@/server/session";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/app-header";

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await currentUser()) redirect("/");
  const { error } = await searchParams;
  const demoUsers = env.demoMode
    ? await rootDb.user.findMany({ where: { isDemo: true }, orderBy: { name: "asc" }, select: { id: true, name: true, title: true, avatarUrl: true, avatarHue: true } })
    : [];

  async function googleSignIn() {
    "use server";
    await signIn("google", { redirectTo: "/" });
  }
  async function demoSignIn(formData: FormData) {
    "use server";
    await signIn("demo", { userId: String(formData.get("userId") ?? ""), redirectTo: "/" });
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-12">
      <div className="mb-10">
        <div className="flex items-center gap-3 text-[60px] leading-none font-semibold tracking-[-0.05em]">
          <Logo size={52} />
          Flingi
        </div>
        <p className="mt-3 text-[20px] text-ink/60">What our team is up to.</p>
      </div>

      {error && (
        <p className="d-shape mb-4 bg-destructive py-2 pr-5 pl-3 text-[15px] text-white">
          {error === "AccessDenied" ? "That account isn't part of this workspace." : "Sign-in didn't work. Please try again."}
        </p>
      )}

      {env.googleAuthConfigured && (
        <form action={googleSignIn}>
          <Button type="submit" className="d-shape press h-12 w-full bg-indigo text-[16px] font-medium text-white">
            Continue with Google Workspace
          </Button>
        </form>
      )}

      {env.demoMode && (
        <section className={env.googleAuthConfigured ? "mt-8" : ""}>
          <h2 className="eyebrow mb-3 text-ink/50">Try the demo as</h2>
          {demoUsers.length === 0 ? (
            <p className="text-[14px] text-muted-foreground">
              No demo data yet. Run <code className="rounded bg-secondary px-1">pnpm db:seed</code>.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {demoUsers.map((u) => (
                <li key={u.id}>
                  <form action={demoSignIn}>
                    <input type="hidden" name="userId" value={u.id} />
                    <button type="submit" className="d-shape press flex w-full items-center gap-3 border-[3px] border-ink bg-sheet py-2 pr-6 pl-3 text-left transition-colors hover:bg-ink hover:text-sheet">
                      <Avatar person={u} size={34} />
                      <span>
                        <span className="block text-[17px] font-semibold">{u.name}</span>
                        <span className="eyebrow block text-[10px] opacity-55">{u.title}</span>
                      </span>
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {!env.demoMode && !env.googleAuthConfigured && (
        <p className="text-[14px] text-muted-foreground">Sign-in isn&apos;t configured. Set AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET, or DEMO_MODE=true for local exploration.</p>
      )}
      {/* Kept out of the way: there for anyone who looks, and for Google's review. */}
      <p className="mt-16 flex gap-3 text-[12px] text-ink/35">
        <a href="/privacy" className="hover:text-ink/70">
          Privacy
        </a>
        <a href="/terms" className="hover:text-ink/70">
          Terms
        </a>
      </p>
    </main>
  );
}
