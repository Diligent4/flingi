import Link from "next/link";
import { splitMentions } from "@/lib/mentions";
import type { MentionablePersonDTO } from "@/lib/dto";

/**
 * Post text with its @mentions shown as people's names. Posts are prose, so "@dana.levi" reads as "Dana Levi".
 * With link (the default) a name opens that person's posts; without it (inside a button, like a headline that
 * toggles the post) it's only marked.
 */
export function MentionText({ text, mentions, link = true }: { text: string; mentions: MentionablePersonDTO[]; link?: boolean }) {
  if (mentions.length === 0) return <>{text}</>;
  const known = new Map(mentions.map((p) => [p.handle, p]));
  return (
    <>
      {splitMentions(text, known).map((part, i) => {
        if (!("mention" in part)) return part.text;
        const who = part.mention;
        return link ? (
          <Link key={i} href={`/?person=${who.id}`} className="font-semibold text-indigo hover:underline">
            {who.name}
          </Link>
        ) : (
          <span key={i} className="underline decoration-indigo/50 decoration-2 underline-offset-[0.15em]">
            {who.name}
          </span>
        );
      })}
    </>
  );
}
