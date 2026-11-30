"use client";

import { EmojiPicker } from "frimousse";

/**
 * The full emoji picker behind the "+" in the reaction row: every emoji, with
 * search, categories and skin tones. Emoji data loads on first open.
 */
export function FullEmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <EmojiPicker.Root onEmojiSelect={({ emoji }) => onPick(emoji)} columns={8} className="isolate flex h-[min(340px,55vh)] w-[19.5rem] max-w-[calc(100vw-2rem)] flex-col">
      <div className="flex items-center gap-2 pb-2">
        <EmojiPicker.Search
          autoFocus
          placeholder="Search emoji"
          aria-label="Search emoji"
          className="d-shape h-9 min-w-0 flex-1 border-2 border-ink/30 bg-transparent pr-3 pl-3 text-[15px] text-ink outline-none placeholder:text-ink/40 focus:border-ink"
        />
        <EmojiPicker.SkinToneSelector aria-label="Change skin tone" title="Skin tone" className="inline-flex size-9 shrink-0 items-center justify-center text-[19px] hover:bg-ink/5" />
      </div>
      <EmojiPicker.Viewport className="relative flex-1 outline-hidden">
        <EmojiPicker.Loading className="absolute inset-0 flex items-center justify-center text-[14px] text-ink/50">Loading emoji</EmojiPicker.Loading>
        <EmojiPicker.Empty className="absolute inset-0 flex items-center justify-center text-[14px] text-ink/50">No emoji found</EmojiPicker.Empty>
        <EmojiPicker.List
          className="pb-1 select-none"
          components={{
            CategoryHeader: ({ category, ...props }) => (
              <div className="eyebrow bg-sheet px-1 pt-2 pb-1 text-ink/50" {...props}>
                {category.label}
              </div>
            ),
            Row: ({ children, ...props }) => (
              <div className="scroll-my-1" {...props}>
                {children}
              </div>
            ),
            Emoji: ({ emoji, ...props }) => (
              <button
                {...props}
                className="flex size-9 items-center justify-center rounded-md text-[22px] data-[active]:bg-ink/10"
                aria-label={emoji.label}
                title={emoji.label}
              >
                {emoji.emoji}
              </button>
            ),
          }}
        />
      </EmojiPicker.Viewport>
    </EmojiPicker.Root>
  );
}
