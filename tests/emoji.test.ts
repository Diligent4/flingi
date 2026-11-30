import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";
import { EMOJI_PATTERN, containsEmoji, sanitizeDisplayContent, stripEmoji } from "@/lib/emoji";
import { EMOJI_SOURCE } from "../eslint-rules/no-decorative-emoji.mjs";
import { demoRecordings } from "@/demo/recordings";
import { demoWaves } from "@/demo/data";
import { DEFAULT_REACTIONS } from "@/components/reactions/reaction-set";

const root = path.resolve(__dirname, "..");

describe("runtime emoji detection", () => {
  it("matches the lint rule pattern exactly", () => {
    expect(EMOJI_PATTERN.source).toBe(EMOJI_SOURCE);
  });

  it("detects common decorative emoji", () => {
    for (const s of ["Shipped \u{1F680}", "\u{2705} done", "\u{1F389}", "Great \u{1F44D}\u{1F3FD}", "\u{2764}\u{FE0F}", "flag \u{1F1FA}\u{1F1F8}", "1\u{FE0F}\u{20E3}"]) {
      expect(containsEmoji(s), s).toBe(true);
    }
  });

  it("allows ordinary typography", () => {
    for (const s of ["A -> B", "Copyright © 2026", "Flingi™", "Steps 1 to 3", "50% faster", "→ next", "#231"]) {
      expect(containsEmoji(s), s).toBe(false);
    }
  });

  it("strips emoji from nested generated content", () => {
    const { value, removed } = sanitizeDisplayContent({ headline: "Launch day \u{1F680}", visual: { steps: [{ label: "\u{2705} Done" }] } });
    expect(value).toEqual({ headline: "Launch day", visual: { steps: [{ label: "Done" }] } });
    expect(removed.length).toBe(2);
    expect(stripEmoji("We did it \u{1F389}!")).toBe("We did it!");
  });

  it("demo recordings and seed records contain no decorative emoji", () => {
    expect(containsEmoji(JSON.stringify(demoRecordings))).toBe(false);
    expect(containsEmoji(JSON.stringify(demoWaves(new Date())))).toBe(false);
  });

  it("the reaction set is real emoji", () => {
    expect(DEFAULT_REACTIONS.every((r) => containsEmoji(r.emoji))).toBe(true);
  });
});

describe("no-decorative-emoji lint rule", () => {
  const eslint = new ESLint({ cwd: root });

  async function lint(code: string, filePath: string) {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, filePath) });
    return result.messages.filter((m) => m.ruleId === "pulse/no-decorative-emoji");
  }

  it("flags emoji in JSX text, string literals and template literals", async () => {
    expect(await lint(`export const A = () => <button>Share \u{1F680}</button>;`, "src/components/x.tsx")).toHaveLength(1);
    expect(await lint(`export const t = "Done \u{2705}";`, "src/lib/x.ts")).toHaveLength(1);
    expect(await lint("export const t = `New \u{2728} ${1}`;", "src/lib/x.ts")).toHaveLength(1);
    expect(await lint(`export const t = "Done \\u{2705}";`, "src/lib/x.ts")).toHaveLength(1);
  });

  it("allows emoji only inside the reaction components", async () => {
    expect(await lint(`export const R = ["\u{1F44D}"];`, "src/components/reactions/reaction-set.ts")).toHaveLength(0);
  });

  it("passes on the whole source tree", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) {
          if (!["generated", "reactions"].includes(name)) walk(p);
        } else if (/\.(ts|tsx)$/.test(name) && containsEmoji(readFileSync(p, "utf8"))) offenders.push(path.relative(root, p));
      }
    };
    walk(path.join(root, "src"));
    expect(offenders).toEqual([]);
  });
});
