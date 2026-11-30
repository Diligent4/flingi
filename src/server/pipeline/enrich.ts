import type { NormalizedEvent } from "./types";

/** Personal and free-mail domains are never treated as customer identifiers. */
export const FREEMAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
]);

/**
 * Stage 2: enrichment from verified identifiers only.
 *
 * - Issue references in GitHub text ("Fixes #88", "relay#88") become issue refs.
 * - External participant email domains become customer refs.
 *
 * We deliberately don't link records on name similarity: "Kestrel" in a Slack
 * message is not evidence that it is the same customer as kestrel.io in CRM.
 */
export function enrichEntityRefs(e: NormalizedEvent, companyDomains: string[]): string[] {
  const refs = new Set(e.entityRefs);

  if (e.provider === "GITHUB") {
    const repo = (e.payload?.repo as string | undefined) ?? null;
    if (repo) {
      const issueRe = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|part of|related to)\s+#(\d+)\b/gi;
      for (const m of e.body.matchAll(issueRe)) refs.add(`github:issue:${repo}#${m[1]}`);
      const crossRe = /\b([\w.-]+\/[\w.-]+)#(\d+)\b/g;
      for (const m of e.body.matchAll(crossRe)) refs.add(`github:issue:${m[1]}#${m[2]}`);
    }
  }

  const company = new Set(companyDomains.map((d) => d.toLowerCase()));
  for (const a of e.actors) {
    if (a.provider !== "EMAIL") continue;
    const domain = a.externalId.split("@")[1]?.toLowerCase();
    if (domain && !company.has(domain) && !FREEMAIL.has(domain)) refs.add(`customer:domain:${domain}`);
  }
  return [...refs].sort();
}
