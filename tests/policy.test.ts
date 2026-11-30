import { describe, expect, it } from "vitest";
import { decide, effectivePolicy, mostRestrictive, sensitiveRuleFlags, REVIEW_WINDOW_MS, type StoryAssessment } from "@/lib/policy";

const safe: StoryAssessment = { relevance: 0.9, grounding: 0.95, sensitivity: "LOW", ruleFlags: [] };
const owner = { autoPublish: true, autoPublishDisabledOn: [] };
const src = (policy: "IMMEDIATE" | "REVIEW_WINDOW" | "MANUAL" | "EXCLUDED", provider = "GITHUB" as const) => ({ provider, policy, enabled: true });

describe("publishing policy", () => {
  it("picks the most restrictive policy", () => {
    expect(mostRestrictive("IMMEDIATE", "REVIEW_WINDOW")).toBe("REVIEW_WINDOW");
    expect(mostRestrictive("MANUAL", "IMMEDIATE", "REVIEW_WINDOW")).toBe("MANUAL");
    expect(mostRestrictive("EXCLUDED", "IMMEDIATE")).toBe("EXCLUDED");
  });

  it("combined evidence takes the most restrictive source policy", () => {
    expect(effectivePolicy([src("IMMEDIATE"), src("REVIEW_WINDOW")], safe, owner).policy).toBe("REVIEW_WINDOW");
    expect(effectivePolicy([src("IMMEDIATE"), src("EXCLUDED")], safe, owner).policy).toBe("EXCLUDED");
  });

  it("sensitivity can only tighten, never loosen", () => {
    for (const level of ["MEDIUM", "HIGH"] as const) {
      expect(effectivePolicy([src("IMMEDIATE")], { ...safe, sensitivity: level }, owner).policy).toBe("MANUAL");
    }
    // A LOW sensitivity rating never relaxes a manual source.
    expect(effectivePolicy([src("MANUAL")], safe, owner).policy).toBe("MANUAL");
    expect(effectivePolicy([src("EXCLUDED")], { ...safe, sensitivity: "LOW" }, owner).policy).toBe("EXCLUDED");
  });

  it("deterministic rule hits force manual review regardless of the model", () => {
    const r = effectivePolicy([src("IMMEDIATE")], { ...safe, ruleFlags: ["compensation"] }, owner);
    expect(r.policy).toBe("MANUAL");
    expect(r.reason).toContain("compensation");
  });

  it("weak grounding forces manual review", () => {
    expect(effectivePolicy([src("REVIEW_WINDOW")], { ...safe, grounding: 0.5 }, owner).policy).toBe("MANUAL");
  });

  it("employee preferences restrict but never loosen", () => {
    expect(effectivePolicy([src("REVIEW_WINDOW")], safe, { autoPublish: false, autoPublishDisabledOn: [] }).policy).toBe("MANUAL");
    expect(effectivePolicy([src("REVIEW_WINDOW", "GMAIL" as never)], safe, { autoPublish: true, autoPublishDisabledOn: ["GMAIL"] }).policy).toBe("MANUAL");
    expect(effectivePolicy([src("MANUAL")], safe, { autoPublish: true, autoPublishDisabledOn: [] }).policy).toBe("MANUAL");
  });

  it("never shares automatically about someone who hasn't signed in yet", () => {
    const r = effectivePolicy([src("REVIEW_WINDOW", "SLACK" as never)], safe, { autoPublish: true, autoPublishDisabledOn: [], activated: false });
    expect(r.policy).toBe("MANUAL");
    expect(r.basePolicy).toBe("REVIEW_WINDOW");
    const mixed = effectivePolicy([src("IMMEDIATE"), src("IMMEDIATE", "SLACK" as never)], safe, { autoPublish: true, autoPublishDisabledOn: [], activated: false });
    expect(mixed.policy).toBe("MANUAL");
  });

  it("GitHub work goes straight to the feed, even before the author signs in", () => {
    const notSignedIn = { autoPublish: true, autoPublishDisabledOn: [], activated: false };
    const r = effectivePolicy([src("IMMEDIATE")], safe, notSignedIn);
    expect(r.policy).toBe("IMMEDIATE");
    expect(decide(r, safe, new Date()).kind).toBe("publish_now");
    // The usual checks still hold it back.
    expect(effectivePolicy([src("IMMEDIATE")], { ...safe, sensitivity: "MEDIUM" }, notSignedIn).policy).toBe("MANUAL");
    expect(effectivePolicy([src("IMMEDIATE")], { ...safe, ruleFlags: ["credentials"] }, notSignedIn).policy).toBe("MANUAL");
    // And a signed-in author who turned GitHub sharing off is respected.
    expect(effectivePolicy([src("IMMEDIATE")], safe, { autoPublish: true, autoPublishDisabledOn: ["GITHUB"], activated: true }).policy).toBe("MANUAL");
  });

  it("borderline stories go to review and can never become automatic", () => {
    const borderline = { ...safe, relevance: 0.5 };
    const r = effectivePolicy([src("IMMEDIATE")], borderline, owner);
    expect(r.basePolicy).toBe("MANUAL");
    expect(decide(r, borderline, new Date()).kind).toBe("needs_approval");
    expect(decide(r, { ...safe, relevance: 0.2 }, new Date()).kind).toBe("reject");
  });

  it("disabled sources exclude the story", () => {
    expect(effectivePolicy([{ provider: "SLACK", policy: "IMMEDIATE", enabled: false }], safe, owner).policy).toBe("EXCLUDED");
  });

  it("maps policies to decisions", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    expect(decide(effectivePolicy([src("IMMEDIATE")], safe, null), safe, now)).toEqual({ kind: "publish_now" });
    const scheduled = decide(effectivePolicy([src("REVIEW_WINDOW")], safe, owner), safe, now);
    expect(scheduled).toEqual({ kind: "schedule", publishAt: new Date(now.getTime() + REVIEW_WINDOW_MS) });
    expect(decide(effectivePolicy([src("MANUAL")], safe, owner), safe, now).kind).toBe("needs_approval");
    expect(decide(effectivePolicy([src("IMMEDIATE")], { ...safe, relevance: 0.2 }, owner), { ...safe, relevance: 0.2 }, now).kind).toBe("reject");
  });
});

describe("sensitive content rules", () => {
  it("flags commercial, personnel, health, legal and credential content", () => {
    expect(sensitiveRuleFlags(["They asked for a 15% discount on renewal"])).toContain("commercial terms");
    expect(sensitiveRuleFlags(["Her salary review is next week"])).toContain("compensation");
    expect(sensitiveRuleFlags(["He is on a performance improvement plan"])).toContain("personnel");
    expect(sensitiveRuleFlags(["out on sick leave"])).toContain("health");
    expect(sensitiveRuleFlags(["the lawsuit was filed"])).toContain("legal");
    expect(sensitiveRuleFlags(["rotate the api key"])).toContain("credentials");
    expect(sensitiveRuleFlags(["Please keep this confidential"])).toContain("confidential");
  });

  it("does not flag ordinary engineering updates", () => {
    expect(sensitiveRuleFlags(["Retries now resume from the last completed step", "p95 latency went from 4ms to 6ms"])).toEqual([]);
  });

  it("does not mistake engineering words for HR or medical ones", () => {
    const engineering = [
      "404 shown as 'Session terminated', no diagnosis",
      "404 diagnosed: URL may be wrong",
      "The webhook fired twice; the process was terminated by the watchdog",
      "pip install -r requirements.txt",
      "Health check endpoint now returns build info",
      "The worker resigns its lease when it shuts down",
    ];
    expect(sensitiveRuleFlags(engineering)).toEqual([]);
  });

  it("still flags the HR and medical sense", () => {
    for (const text of ["She was let go on Monday", "He has resigned from the company", "Dana is on a PIP", "termination of his employment", "He was diagnosed with flu", "out on medical leave", "she's in the hospital"]) {
      const flags = sensitiveRuleFlags([text]);
      expect(flags.includes("personnel") || flags.includes("health"), text).toBe(true);
    }
  });
});
