import { z } from "zod";
import { requireWorkspaceId } from "@/lib/tenant";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Story rules and private-source detail.
 *
 * - Detail: how much a story may take from someone's private sources (mail,
 *   meetings, CRM). Each person picks their own level.
 * - Rules: plain-language instructions every story must follow, such as
 *   "Never mention Acme Ventures". Company rules (set by admins) apply to every
 *   story; personal rules apply to stories about that person's work.
 *
 * Rules go to the writer and the fact-checker. On top of that, a rule naming
 * something that must never be mentioned is enforced in code: a story that
 * still mentions it is held for its owner's approval, whatever the model says.
 */

export const Detail = z.enum(["light", "balanced", "full"]);
export type Detail = z.infer<typeof Detail>;
export const DEFAULT_DETAIL: Detail = "balanced";

export const DETAIL_LABELS: Record<Detail, { label: string; hint: string }> = {
  light: { label: "Big picture", hint: "What you're working on and where it stands. No names, amounts or dates from your mail." },
  balanced: { label: "Balanced", hint: "Companies and progress, but no outside individuals, amounts or terms." },
  full: { label: "Detailed", hint: "Names, organisations and dates are fine, as long as nothing is sensitive." },
};

const DETAIL_PROMPTS: Record<Detail, string> = {
  light:
    "Keep it to the big picture: the kind of work and where it stands. Do not name people or organisations outside the company, and leave out amounts, dates, places and other specifics taken from these records.",
  balanced:
    "Organisations may be named when they matter to the story, but do not name individuals outside the company, and leave out amounts, prices, contract terms and other private specifics taken from these records.",
  full: "Specifics such as names, organisations and dates may be used when they matter, but never anything sensitive, and never quote the records.",
};

export function detailInstruction(detail: Detail): string {
  return `Some of these records come from private sources (someone's mailbox, meetings or the CRM). ${DETAIL_PROMPTS[detail]}`;
}

export const RuleList = z.array(z.string().trim().min(1).max(300)).max(40);

const KEY = "rules";

export async function getCompanyRules(): Promise<string[]> {
  const row = await db.setting.findFirst({ where: { key: KEY } });
  const parsed = RuleList.safeParse((row?.value as { rules?: unknown } | null)?.rules);
  return parsed.success ? parsed.data : [];
}

export async function setCompanyRules(rules: string[], updatedById: string | null) {
  const value = { rules: RuleList.parse(rules) } as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({ where: { workspaceId_key: { workspaceId: await requireWorkspaceId("settings"), key: KEY } }, create: { key: KEY, value, updatedById }, update: { value, updatedById } });
}

/** One rule per line, blanks and duplicates removed. */
export function parseRules(text: string): string[] {
  return [...new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))];
}

/**
 * Names a rule says must never be mentioned. Understands "Never mention X",
 * "Don't mention X", "X should not be mentioned (anywhere)" and quoted names.
 * When the subject has a capitalised name in it ("investor Acme Ventures"),
 * the name itself is what gets checked.
 */
export function blockedTerms(rules: string[]): string[] {
  const terms = new Set<string>();
  for (const rule of rules) {
    const quoted = [...rule.matchAll(/["“']([^"”']{2,})["”']/g)].map((m) => m[1].trim());
    if (quoted.length) {
      quoted.forEach((q) => terms.add(q));
      continue;
    }
    const m =
      rule.match(/^\s*(?:never|don'?t|do not|please don'?t)\s+(?:ever\s+)?(?:mention|name|refer to|talk about|write about)\s+(.+?)\s*\.?\s*$/i) ??
      rule.match(/^\s*(.+?)\s+(?:should|must|may)\s*(?:not|n't)\s+be\s+(?:mentioned|named|referred to)\b/i);
    if (!m) continue;
    const subject = m[1].replace(/\s+(anywhere|ever|at all|in (any )?posts?|in stories)\s*$/i, "").trim();
    const names = subject.match(/\b[A-Z0-9][\w&.-]*(?:\s+[A-Z0-9][\w&.-]*)*/g);
    terms.add((names?.sort((a, b) => b.length - a.length)[0] ?? subject).trim());
  }
  return [...terms].filter((t) => t.length >= 2);
}

/** The blocked terms a piece of text mentions, case-insensitively and on word boundaries. */
export function mentionsBlocked(texts: string[], terms: string[]): string[] {
  const joined = texts.join("\n");
  return terms.filter((t) => new RegExp(`(^|[^\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "iu").test(joined));
}
