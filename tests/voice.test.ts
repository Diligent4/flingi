import { beforeEach, describe, expect, it } from "vitest";
import { storySystem, verifySystem, voiceSection } from "@/server/ai/prompts";
import { DEFAULT_VOICE, getVoice, setVoice } from "@/server/voice";
import { resetDb } from "./helpers";

const lore = ["The product used to be called Flingoos.", "Someone always misses the burger order."];

describe("house voice prompts", () => {
  it("straight tone has no jokes and no lore", () => {
    const s = voiceSection({ tone: "straight", lore });
    expect(s).toContain("No jokes");
    expect(s).not.toContain("Flingoos");
    expect(verifySystem({ tone: "straight", lore })).not.toContain("house voice");
  });

  it("playful tone includes the lore and the guard rails", () => {
    const s = storySystem({ tone: "playful", lore });
    expect(s).toContain("Flingoos");
    expect(s).toMatch(/At most one light touch per post/);
    expect(s).toMatch(/Never joke in posts about customer problems/);
    expect(s).toMatch(/Lore is colour, not evidence/);
    expect(s).toMatch(/when that person appears in the records/);
  });

  it("tells the fact-checker that asides are not claims, but invented events still are", () => {
    const v = verifySystem({ tone: "light", lore });
    expect(v).toMatch(/not a factual claim/);
    expect(v).toMatch(/Do flag it if it states or implies that something happened/);
  });
});

describe("house voice storage", () => {
  beforeEach(resetDb);
  it("defaults to light with no lore, and round-trips", async () => {
    expect(await getVoice()).toEqual(DEFAULT_VOICE);
    await setVoice({ tone: "playful", lore }, null);
    expect(await getVoice()).toEqual({ tone: "playful", lore });
  });
});
