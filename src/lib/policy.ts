import { setting } from "@/lib/setting";
/**
 * Publishing policy. Pure functions only, so the same logic runs when a
 * suggestion is created, when preferences change, and again inside the
 * publication transaction.
 *
 * Rule: the most restrictive applicable setting always wins. The AI
 * sensitivity assessment can only make a policy stricter, never looser.
 */

export type Policy = "IMMEDIATE" | "REVIEW_WINDOW" | "MANUAL" | "EXCLUDED";
export type SensitivityLevel = "LOW" | "MEDIUM" | "HIGH";
export type ProviderName = "GITHUB" | "SLACK" | "READAI" | "GMAIL" | "HUBSPOT" | "LINEAR" | "JIRA" | "GCAL" | "MANUAL";

export const REVIEW_WINDOW_MS = 3 * 60 * 60 * 1000;
const envNumber = (name: string, fallback: number) => {
  const v = Number(setting(name));
  return Number.isFinite(v) && v > 0 && v <= 1 ? v : fallback;
};
/** Below this, a story is dropped. */
export const MIN_RELEVANCE = envNumber("MIN_RELEVANCE", 0.35);
/** Below this (but above MIN_RELEVANCE), a story may only reach the person's digest for review. */
export const AUTO_RELEVANCE = envNumber("AUTO_RELEVANCE", 0.6);
export const MIN_GROUNDING_FOR_AUTO = 0.8;

const ORDER: Policy[] = ["IMMEDIATE", "REVIEW_WINDOW", "MANUAL", "EXCLUDED"];

export function mostRestrictive(...policies: Policy[]): Policy {
  return policies.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "IMMEDIATE");
}

export interface SourcePolicyInput {
  provider: ProviderName;
  policy: Policy;
  enabled: boolean;
}

export interface StoryAssessment {
  relevance: number;
  grounding: number;
  sensitivity: SensitivityLevel;
  /** Deterministic sensitive-content rule hits. Any hit forces manual review. */
  ruleFlags: string[];
}

export interface OwnerPreferences {
  autoPublish: boolean;
  autoPublishDisabledOn: ProviderName[];
  /** False until the person has signed in and finished the welcome. Nobody is shared about automatically before they've seen Flingi. */
  activated?: boolean;
}

export interface PolicyResult {
  /** Policy from sources and content assessment, before employee preferences. */
  basePolicy: Policy;
  /** Policy after employee preferences. */
  policy: Policy;
  reason: string | null;
}

/** Policy from sources and content only. Used to decide whether auto-publishing is possible at all. */
export function basePolicy(sources: SourcePolicyInput[], a: StoryAssessment): { policy: Policy; reason: string | null } {
  if (sources.length === 0) return { policy: "EXCLUDED", reason: "No supporting sources" };
  if (sources.some((s) => !s.enabled)) return { policy: "EXCLUDED", reason: "A source is disabled" };

  let policy = mostRestrictive(...sources.map((s) => s.policy));
  let reason: string | null = policy === "MANUAL" ? "Source requires approval" : null;
  if (policy === "EXCLUDED") return { policy, reason: "A source is excluded from publishing" };

  if (a.ruleFlags.length > 0) {
    policy = mostRestrictive(policy, "MANUAL");
    reason = `May contain sensitive information (${a.ruleFlags.join(", ")})`;
  } else if (a.sensitivity !== "LOW") {
    policy = mostRestrictive(policy, "MANUAL");
    reason = "May contain sensitive information";
  } else if (a.grounding < MIN_GROUNDING_FOR_AUTO) {
    policy = mostRestrictive(policy, "MANUAL");
    reason = "Some details could not be fully verified against the sources";
  } else if (a.relevance < AUTO_RELEVANCE) {
    policy = mostRestrictive(policy, "MANUAL");
    reason = "Might be worth sharing. Your call.";
  }
  return { policy, reason };
}

/** Applies employee preferences on top of the base policy. Preferences can only restrict. */
export function applyPreferences(
  base: { policy: Policy; reason: string | null },
  providers: ProviderName[],
  owner: OwnerPreferences | null,
): PolicyResult {
  let policy = base.policy;
  let reason = base.reason;
  if (owner && (policy === "IMMEDIATE" || policy === "REVIEW_WINDOW")) {
    // GitHub work is already visible to the whole company, so it doesn't wait for
    // the author to sign in. Everything else does.
    const alreadyVisible = providers.length > 0 && providers.every((p) => p === "GITHUB");
    if (owner.activated === false && !alreadyVisible) {
      policy = "MANUAL";
      reason = "Not shared automatically until you've signed in to Flingi and finished the welcome";
    } else if (!owner.autoPublish) {
      policy = "MANUAL";
      reason = "Automatic sharing is turned off in your preferences";
    } else if (providers.some((p) => owner.autoPublishDisabledOn.includes(p))) {
      policy = "MANUAL";
      reason = "Automatic sharing is turned off for this source";
    }
  }
  return { basePolicy: base.policy, policy, reason };
}

export function effectivePolicy(
  sources: SourcePolicyInput[],
  assessment: StoryAssessment,
  owner: OwnerPreferences | null,
): PolicyResult {
  return applyPreferences(
    basePolicy(sources, assessment),
    sources.map((s) => s.provider),
    owner,
  );
}

export type Decision =
  | { kind: "reject"; reason: string }
  | { kind: "publish_now" }
  | { kind: "schedule"; publishAt: Date }
  | { kind: "needs_approval"; reason: string };

export function decide(result: PolicyResult, assessment: StoryAssessment, now: Date): Decision {
  if (assessment.relevance < MIN_RELEVANCE) return { kind: "reject", reason: "Not significant enough to share" };
  // Borderline stories are offered for review, never shared automatically.
  if (assessment.relevance < AUTO_RELEVANCE && result.policy !== "EXCLUDED") {
    return { kind: "needs_approval", reason: "Might be worth sharing. Your call." };
  }
  switch (result.policy) {
    case "EXCLUDED":
      return { kind: "reject", reason: result.reason ?? "Excluded from publishing" };
    case "IMMEDIATE":
      return { kind: "publish_now" };
    case "REVIEW_WINDOW":
      return { kind: "schedule", publishAt: new Date(now.getTime() + REVIEW_WINDOW_MS) };
    case "MANUAL":
      return { kind: "needs_approval", reason: result.reason ?? "Needs your approval" };
  }
}

/** Deterministic sensitive-topic rules. These run regardless of what the model says. */
const SENSITIVE_RULES: Array<[string, RegExp]> = [
  ["compensation", /\b(salary|salaries|compensation|bonus(es)?|equity grant|payroll|pay (rise|raise|cut))\b/i],
  // Personnel and health words double as engineering words ("session terminated",
  // "the hook fired", "404 diagnosed", "pip install"), so these need the HR or
  // medical sense, not just the word.
  ["personnel", /\b(performance (review|improvement plan)|terminat(ed|ion) of (his|her|their) (employment|contract)|(was|were|been|being|got|get) (fired|let go|laid off)|layoffs?|(has|have|had) resigned|resign(ed|s|ing)? from|resignation|disciplinary|HR (case|complaint))\b/i],
  ["personnel", /\bPIP\b/],
  ["health", /\b(medical (leave|condition|issue|appointment|reasons|emergency)|diagnosed with|sick (leave|day)|maternity|paternity|disability leave|on disability|surgery|hospitali[sz]ed|in (the )?hospital)\b/i],
  ["legal", /\b(lawsuit|litigation|legal (hold|action|counsel)|subpoena|settlement|NDA|under NDA)\b/i],
  ["commercial terms", /\b(discount(ed)?|price (concession|reduction)|pricing exception|contract (terms|value)|renewal price|\$\s?\d[\d,.]*\s?(k|m|K|M)?\b|\d+\s?% (off|discount))/i],
  ["confidential", /\b(confidential|do not share|don't share|internal only|not for distribution|off the record)\b/i],
  ["credentials", /\b(password|api[_ -]?key|secret key|private key|access token|BEGIN (RSA|OPENSSH) PRIVATE KEY)\b/i],
  ["fundraising", /\b(term sheet|acquisition|acquire|M&A|valuation|fundrais(e|ing)|investor update)\b/i],
];

export function sensitiveRuleFlags(texts: string[]): string[] {
  const joined = texts.join("\n");
  return [...new Set(SENSITIVE_RULES.filter(([, re]) => re.test(joined)).map(([name]) => name))];
}
