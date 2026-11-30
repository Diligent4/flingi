"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { onMarkedSeen } from "@/components/feed/seen";
import { LogOut, Settings } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Composer } from "@/components/composer";
import { Notifications } from "@/components/notifications/notifications";
import type { PersonDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/", label: "Team Feed", short: "Feed" },
  { href: "/digest", label: "My Digest", short: "Digest" },
];

/**
 * The Flingi mark: the Diligent4 D (flat side, straight top and bottom runs, a
 * half-circle bowl; 24 x 28, bowl radius 14) filled with three equal circles
 * that mix where they cross, like a Venn diagram of the team.
 *
 * Three equal circles (r 13) sit mirrored about the D's horizontal centre
 * line, sized like a Venn diagram. The yellow and blue circles' spacing is solved so
 * the sun/pink and pink/sky crossings land exactly on the bowl's edge, at
 * (20, 3.35) and (20, 28.65); the sun/sky crossing falls outside the
 * stem and is clipped away.
 *
 * Sun x pink, sun x sky and pink x sky multiply into red-orange, green and violet;
 * the triple overlap is filled with ink instead of turning muddy brown.
 */
const LOGO_D = "M4 2H14A14 14 0 0 1 14 30H4Z";
const LOGO_R = 13;
const LOGO_CORE = "M11.25 21.562A13 13 0 0 0 19.148 16A13 13 0 0 0 11.25 10.438A13 13 0 0 0 11.25 21.562Z";
const LOGO_CIRCLES = [
  { cx: 8.25, cy: 8.913, fill: "var(--sun)" },
  { cx: 23, cy: 16, fill: "var(--pink)" },
  { cx: 8.25, cy: 23.087, fill: "var(--sky)" },
];

export function Logo({ size = 30 }: { size?: number }) {
  const id = `pulse-d-${size}`;
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 32 32" className="shrink-0">
      <defs>
        <clipPath id={id}>
          <path d={LOGO_D} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id})`} style={{ isolation: "isolate" }}>
        {LOGO_CIRCLES.map((c) => (
          <circle key={c.fill} cx={c.cx} cy={c.cy} r={LOGO_R} fill={c.fill} style={{ mixBlendMode: "multiply" }} />
        ))}
      </g>
      <path d={LOGO_CORE} fill="var(--ink)" />
    </svg>
  );
}

export function AppHeader({
  viewer,
  digestCount,
  feedCount = 0,
  notificationCount = 0,
  signOutAction,
  aiAvailable,
  demo,
}: {
  viewer: PersonDTO;
  digestCount: number;
  /** Posts new to the viewer: unseen, or with new replies. */
  feedCount?: number;
  /** Unread reactions, replies and mentions. */
  notificationCount?: number;
  signOutAction: () => Promise<void>;
  aiAvailable: boolean;
  demo: boolean;
}) {
  const pathname = usePathname();
  const liveFeedCount = useLiveCount(feedCount);
  const [accountOpen, setAccountOpen] = useState(false);
  const active = pathname.startsWith("/digest") ? "/digest" : pathname === "/" || pathname.startsWith("/p/") ? "/" : null;

  return (
    <header className="sticky top-0 z-30 bg-paper/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-2xl items-center gap-2 px-4 sm:gap-4 sm:px-5">
        <Link href="/" className="relative flex shrink-0 items-center gap-2 text-[22px] font-semibold tracking-[-0.04em] text-ink">
          <Logo />
          <span className="hidden sm:inline">Flingi</span>
          {/* On phones the chip sits under the mark, so the header row keeps room for its buttons. */}
          {demo && (
            <span className="eyebrow d-shape absolute top-full left-0 mt-0.5 bg-sun py-px pr-1.5 pl-1 text-[8px] text-ink sm:static sm:mt-0 sm:py-0.5 sm:pr-2.5 sm:pl-1.5 sm:text-[10px]">
              Demo
            </span>
          )}
        </Link>

        <nav aria-label="Primary" className="mx-auto flex items-center gap-1">
          {TABS.map((t) => (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active === t.href ? "page" : undefined}
              className={cn(
                "d-shape inline-flex h-9 items-center gap-2 pr-4 pl-3 text-[15px] font-medium whitespace-nowrap transition-colors",
                active === t.href ? "bg-ink text-sheet" : "text-ink/55 hover:text-ink",
              )}
            >
              <span className="hidden sm:inline">{t.label}</span>
              <span className="sm:hidden">{t.short}</span>
              {(() => {
                const n = t.href === "/digest" ? digestCount : t.href === "/" ? liveFeedCount : 0;
                if (n <= 0) return null;
                return (
                  <span className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11.5px] font-semibold tabular-nums", active === t.href ? "bg-sun text-ink" : "bg-indigo text-white")}>
                    {n > 99 ? "99+" : n}
                  </span>
                );
              })()}
            </Link>
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <Composer aiAvailable={aiAvailable} viewerId={viewer.id} />
          <Notifications initialCount={notificationCount} />
          <Popover open={accountOpen} onOpenChange={setAccountOpen}>
            <PopoverTrigger asChild>
              <button type="button" aria-label="Account" className="press rounded-full">
                <Avatar person={viewer} size={32} />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="d-card w-60 border-[3px] border-ink bg-sheet p-2 pr-6 shadow-none">
              <div className="px-2 py-2">
                <div className="text-[16px] font-semibold">{viewer.name}</div>
                {viewer.title && <div className="eyebrow mt-0.5 text-[10px] text-ink/50">{viewer.title}</div>}
              </div>
              {/* The header stays mounted when the page changes, so the menu closes itself. */}
              <Link href="/settings" onClick={() => setAccountOpen(false)} className="d-shape flex items-center gap-2 px-2 py-2 text-[15px] hover:bg-ink hover:text-sheet">
                <Settings className="size-4" /> Settings
              </Link>
              <form action={signOutAction}>
                <button type="submit" className="d-shape flex w-full items-center gap-2 px-2 py-2 text-left text-[15px] hover:bg-ink hover:text-sheet">
                  <LogOut className="size-4" /> Sign out
                </button>
              </form>
            </PopoverContent>
          </Popover>
        </div>
      </div>
    </header>
  );
}

/** The Feed tab's count, less what's been read since the layout last rendered it. */
function useLiveCount(initial: number) {
  const [state, setState] = useState({ initial, read: 0 });
  // A fresh count from the server (after a refresh) starts over.
  if (state.initial !== initial) setState({ initial, read: 0 });
  useEffect(() => onMarkedSeen((n) => setState((s) => ({ ...s, read: s.read + n }))), []);
  return Math.max(0, initial - state.read);
}
