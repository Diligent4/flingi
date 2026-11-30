/**
 * Bold block colours for visuals, rotated by position so neighbours differ.
 * Class names are spelled out in full so Tailwind can see them.
 */
export const BLOCKS = [
  { bg: "bg-indigo", text: "text-white", soft: "text-white/75" },
  { bg: "bg-tangerine", text: "text-ink", soft: "text-ink/70" },
  { bg: "bg-lime", text: "text-ink", soft: "text-ink/70" },
  { bg: "bg-pink", text: "text-ink", soft: "text-ink/70" },
  { bg: "bg-sky", text: "text-ink", soft: "text-ink/70" },
  { bg: "bg-sun", text: "text-ink", soft: "text-ink/70" },
] as const;

export type Block = (typeof BLOCKS)[number];

export function blockAt(index: number): Block {
  return BLOCKS[((index % BLOCKS.length) + BLOCKS.length) % BLOCKS.length];
}
