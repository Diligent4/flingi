"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp } from "lucide-react";

const POLL_MS = 60_000;

/**
 * While the feed is open, offers new posts as they're published instead of reshuffling the page under the reader.
 * Keyed by `newest` where it's used, so it starts fresh after each refresh.
 */
export function NewPostsPill({ newest }: { newest: string | null }) {
  const router = useRouter();
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch("/api/feed/latest", { cache: "no-store" });
          const { latest } = (await res.json()) as { latest: string | null };
          if (latest && (!newest || latest > newest)) {
            setAvailable(true);
            return; // stop polling until the reader picks them up
          }
        } catch {
          // offline for a moment: check again later
        }
      }
      timer = setTimeout(check, POLL_MS);
    };
    timer = setTimeout(check, POLL_MS);
    return () => clearTimeout(timer);
  }, [newest]);

  if (!available) return null;
  return (
    <div className="pointer-events-none sticky top-20 z-20 flex justify-center">
      <button
        type="button"
        onClick={() => {
          window.scrollTo({ top: 0, behavior: "smooth" });
          router.refresh();
        }}
        className="d-shape press pointer-events-auto inline-flex h-10 items-center gap-2 border-[3px] border-ink bg-indigo pr-5 pl-3.5 text-[15px] font-semibold text-white"
      >
        <ArrowUp className="size-4" /> New posts
      </button>
    </div>
  );
}
