"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { Textarea } from "@/components/ui/textarea";
import { Avatar } from "@/components/avatar";
import { mentionablePeopleAction } from "@/app/actions";
import { mentionAtCaret } from "@/lib/mentions";
import type { MentionablePersonDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";
import { useViewer } from "@/components/viewer-context";

/** The workspace's people, fetched the first time someone types "@" and kept for the page's life. */
let peoplePromise: Promise<MentionablePersonDTO[]> | null = null;
export function loadPeople() {
  peoplePromise ??= mentionablePeopleAction().then((res) => {
    if (res.ok) return res.data ?? [];
    peoplePromise = null; // try again next time
    return [];
  });
  return peoplePromise;
}

const MAX_OPTIONS = 6;

/** Handle matches first, then any word of the name. Never the person typing. */
function match(everyone: MentionablePersonDTO[], query: string, viewerId: string | null) {
  const people = everyone.filter((p) => p.id !== viewerId);
  if (!query) return people.slice(0, MAX_OPTIONS);
  const byHandle = people.filter((p) => p.handle.startsWith(query));
  const byName = people.filter((p) => !byHandle.includes(p) && p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(query)));
  return [...byHandle, ...byName].slice(0, MAX_OPTIONS);
}

type TextareaProps = Omit<React.ComponentProps<typeof Textarea>, "value" | "onChange">;

/**
 * A textarea that suggests people when you type "@". Arrow keys move through the list, Enter or Tab picks, Escape
 * closes it. Keys it doesn't use (Cmd/Ctrl+Enter to send, for one) go on to the caller's onKeyDown.
 */
export function MentionTextarea({ value, onChange, onKeyDown, onBlur, ...props }: TextareaProps & { value: string; onChange: (value: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [people, setPeople] = useState<MentionablePersonDTO[] | null>(null);
  // The list opens above the box: on a phone the keyboard sits right below it.
  /** The mention being typed: from the "@" (start) to the caret (end). */
  const [at, setAt] = useState<{ query: string; start: number; end: number } | null>(null);
  /** Where the caret goes once a picked mention is in the text. */
  const caretAfterPick = useRef<number | null>(null);
  const [active, setActive] = useState(0);
  const { id: viewerId } = useViewer();
  const options = useMemo(() => (at && people ? match(people, at.query, viewerId) : []), [at, people, viewerId]);
  const open = options.length > 0;

  const track = (text: string, caret: number | null) => {
    const found = caret === null ? null : mentionAtCaret(text, caret);
    const next = found && caret !== null ? { ...found, end: caret } : null;
    setAt((prev) => (prev?.query === next?.query && prev?.start === next?.start && prev?.end === next?.end ? prev : next));
    if (next?.query !== at?.query) setActive(0);
    if (next && !people) loadPeople().then(setPeople);
  };

  const pick = (p: MentionablePersonDTO) => {
    if (!at) return;
    const insert = `@${p.handle} `;
    onChange(value.slice(0, at.start) + insert + value.slice(at.end));
    setAt(null);
    caretAfterPick.current = at.start + insert.length;
  };

  // Put the caret after the mention once the new text has rendered.
  useLayoutEffect(() => {
    const el = ref.current;
    const caret = caretAfterPick.current;
    if (!el || caret === null) return;
    caretAfterPick.current = null;
    el.focus();
    el.setSelectionRange(caret, caret);
  }, [value]);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(o) => !o && setAt(null)}>
      <PopoverPrimitive.Anchor asChild>
        <Textarea
          {...props}
          ref={ref}
          value={value}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            onChange(e.target.value);
            track(e.target.value, e.target.selectionStart);
          }}
          onSelect={(e) => track(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={(e) => {
            setAt(null);
            onBlur?.(e);
          }}
          onKeyDown={(e) => {
            if (open && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((i) => (i + step + options.length) % options.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pick(options[Math.min(active, options.length - 1)]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setAt(null);
                return;
              }
            }
            onKeyDown?.(e);
          }}
        />
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (e.target === ref.current) e.preventDefault();
          }}
          className="d-card z-50 w-64 border-[3px] border-ink bg-sheet p-1.5 pr-5"
        >
          <ul id={listId} role="listbox" aria-label="People">
            {options.map((p, i) => (
              <li
                key={p.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                // Keep focus in the textarea, so the caret stays where the mention goes.
                onMouseDown={(e) => e.preventDefault()}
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
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
