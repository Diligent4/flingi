import Link from "next/link";
import { splitMentions } from "@/lib/mentions";
import type { MentionablePersonDTO } from "@/lib/dto";

/** A comment's text, with the people it mentions linked to their posts. */
export function CommentBody({ body, mentions, className }: { body: string; mentions: MentionablePersonDTO[]; className?: string }) {
  const known = new Map(mentions.map((p) => [p.handle, p]));
  return (
    <p className={className}>
      {splitMentions(body, known).map((part, i) =>
        "mention" in part ? (
          <Link key={i} href={`/?person=${part.mention.id}`} title={part.mention.name} className="font-semibold text-indigo hover:underline">
            {part.text}
          </Link>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}
