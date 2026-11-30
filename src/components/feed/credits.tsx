"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Avatar } from "@/components/avatar";
import { DButton } from "@/components/d-button";
import { loadPeople } from "@/components/mentions/mention-textarea";
import { decideCreditAction, suggestCreditAction } from "@/app/actions";
import type { CreditDTO, MentionablePersonDTO, PersonDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";

/**
 * "Worked on this": who a post credits, and a way to add someone it missed. The post's author (or its reviewer,
 * or an administrator) credits people directly and confirms other people's suggestions; everyone else suggests.
 */
export function Credits({
  postId,
  hasAuthor,
  initial,
}: {
  postId: string;
  /** Whether the post has an author, for saying who confirms. */
  hasAuthor: boolean;
  initial: { contributors: PersonDTO[]; credits: CreditDTO[]; canDecideCredit: boolean };
}) {
  const [state, setState] = useState(initial);
  const [note, setNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { contributors, credits, canDecideCredit } = state;

  const suggest = (p: MentionablePersonDTO) =>
    startTransition(async () => {
      const res = await suggestCreditAction(postId, p.id);
      if (!res.ok) return setNote(res.error);
      if (res.data?.state) setState(res.data.state);
      // A suggestion shows as waiting in the list below; only a direct credit needs saying.
      setNote(res.data?.outcome === "credited" ? `${p.name} is credited.` : null);
    });

  const decide = (c: CreditDTO, accept: boolean) =>
    startTransition(async () => {
      const res = await decideCreditAction(postId, c.id, accept);
      if (!res.ok) return setNote(res.error);
      if (res.data) setState(res.data);
      setNote(accept ? `${c.person.name} is credited.` : null);
    });

  const taken = new Set([...contributors.map((p) => p.id), ...credits.map((c) => c.person.id)]);

  return (
    <div>
      <div className="eyebrow mb-1.5 text-ink/55">Worked on this</div>
      <div className="flex flex-wrap items-center gap-1.5">
        {contributors.map((p) => (
          <Link key={p.id} href={`/?person=${p.id}`} className="d-shape inline-flex items-center gap-1.5 border-2 border-ink/15 py-0.5 pr-3 pl-0.5 text-[13.5px] font-medium hover:border-ink">
            <Avatar person={p} size={22} /> {p.name}
          </Link>
        ))}
        <PersonPicker exclude={taken} onPick={suggest} disabled={pending} label={canDecideCredit ? "Credit someone" : contributors.length ? "Someone missing?" : "Who worked on this?"} />
      </div>
      {credits.length > 0 && (
        <ul className="mt-2.5 space-y-1.5">
          {credits.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 text-[14px] text-ink/75">
              <Avatar person={c.person} size={22} />
              {canDecideCredit ? (
                <>
                  <span className="min-w-0 flex-1">
                    <b className="font-semibold text-ink">{c.suggestedBy.name}</b> suggests crediting <b className="font-semibold text-ink">{c.person.name}</b>
                  </span>
                  <span className="flex gap-1">
                    <DButton tone="indigo" className="h-8" disabled={pending} onClick={() => decide(c, true)}>
                      Credit
                    </DButton>
                    <DButton tone="ghost" className="h-8" disabled={pending} onClick={() => decide(c, false)}>
                      Not them
                    </DButton>
                  </span>
                </>
              ) : (
                <span>
                  You suggested <b className="font-semibold text-ink">{c.person.name}</b>. {hasAuthor ? "Waiting for the author to confirm." : "Waiting for confirmation."}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {note && <p className="mt-2 text-[13px] text-ink/60">{note}</p>}
    </div>
  );
}

function PersonPicker({ exclude, onPick, disabled, label }: { exclude: Set<string>; onPick: (p: MentionablePersonDTO) => void; disabled: boolean; label: string }) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<MentionablePersonDTO[] | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const options = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, "");
    return (people ?? [])
      .filter((p) => !exclude.has(p.id))
      .filter((p) => !q || p.handle.startsWith(q) || p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)))
      .slice(0, 6);
  }, [people, query, exclude]);

  const pick = (p: MentionablePersonDTO) => {
    setOpen(false);
    setQuery("");
    onPick(p);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o && !people) loadPeople().then(setPeople);
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" disabled={disabled} className="d-shape inline-flex items-center gap-1 border-2 border-dashed border-ink/40 py-0.5 pr-3 pl-1.5 text-[13.5px] font-medium text-ink/70 hover:border-ink hover:text-ink disabled:opacity-50">
          <Plus className="size-4" /> {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="d-card w-64 border-[3px] border-ink bg-sheet p-1.5 pr-5 shadow-none">
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (options.length) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
            } else if (e.key === "Enter" && options[active]) {
              e.preventDefault();
              pick(options[active]);
            }
          }}
          placeholder="Name or @handle"
          aria-label="Find a person"
          className="mb-1 w-full border-b-2 border-dashed border-ink/40 bg-transparent px-1.5 py-1.5 text-[14px] outline-none focus:border-ink"
        />
        {people === null ? (
          <div className="h-8 animate-pulse bg-secondary/60" />
        ) : options.length === 0 ? (
          <p className="px-1.5 py-2 text-[13px] text-ink/55">Nobody else to add.</p>
        ) : (
          <ul role="listbox" aria-label="People">
            {options.map((p, i) => (
              <li
                key={p.id}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(p)}
                className={cn("d-shape flex cursor-pointer items-center gap-2 py-1.5 pr-3 pl-1.5", i === active && "bg-ink text-sheet")}
              >
                <Avatar person={p} size={24} />
                <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{p.name}</span>
                <span className={cn("shrink-0 text-[12.5px]", i === active ? "text-sheet/70" : "text-ink/50")}>@{p.handle}</span>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
