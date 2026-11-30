"use client";

import { useState } from "react";
import { RotateCw } from "lucide-react";
import { relativeTime, useNow } from "@/components/time";
import { cn } from "@/lib/utils";
import { startUpdate, useUpdateStatus, type UpdateStatus } from "./update-store";

/** "Updated 2h ago · Update now". Quiet by design; only administrators can start an update. */
export function UpdateTrigger({ initial, canTrigger }: { initial: UpdateStatus; canTrigger: boolean }) {
  const { status, error } = useUpdateStatus(initial);
  const now = useNow(30_000);
  const [clicked, setClicked] = useState(false);
  const running = status?.state === "running";
  const last = status?.finishedAt;

  return (
    <div className="eyebrow flex items-center gap-2 text-ink/45" suppressHydrationWarning>
      <span>{running ? "Updating" : last ? `Updated ${relativeTime(last, now)}` : "Not updated yet"}</span>
      {canTrigger && (
        <>
          <span aria-hidden>·</span>
          <button
            type="button"
            disabled={running || clicked}
            onClick={async () => {
              setClicked(true);
              await startUpdate();
              setClicked(false);
            }}
            className="inline-flex items-center gap-1 text-ink/60 transition-colors hover:text-indigo disabled:opacity-60"
          >
            <RotateCw className={cn("size-3", (running || clicked) && "animate-spin")} />
            {running ? "Running" : "Update now"}
          </button>
        </>
      )}
      {error && <span className="text-destructive normal-case">{error}</span>}
    </div>
  );
}
