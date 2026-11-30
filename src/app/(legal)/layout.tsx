import Link from "next/link";
import { Logo } from "@/components/app-header";

/** Privacy and terms: public, plain, readable without signing in. */
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-5 py-12">
      <Link href="/" className="mb-10 inline-flex items-center gap-2 text-[22px] font-semibold tracking-[-0.04em] text-ink">
        <Logo /> Flingi
      </Link>
      <article className="space-y-4 text-[16px] leading-relaxed text-ink/80 [&_h1]:text-[36px] [&_h1]:leading-tight [&_h1]:font-semibold [&_h1]:tracking-[-0.04em] [&_h1]:text-ink [&_h2]:pt-4 [&_h2]:text-[20px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-1.5">
        {children}
      </article>
      <footer className="mt-12 flex gap-4 border-t-2 border-ink/10 pt-5 text-[13px] text-ink/50">
        <Link href="/privacy" className="hover:text-ink">
          Privacy
        </Link>
        <Link href="/terms" className="hover:text-ink">
          Terms
        </Link>
      </footer>
    </main>
  );
}
