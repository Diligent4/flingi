import { beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { verifyGithubSignature, commitEmails } from "@/server/connectors/github";
import { verifySlackSignature } from "@/server/connectors/slack";
import { verifyHubspotSignature } from "@/server/connectors/hubspot";
import { ReadAiPayload, readAiEvent } from "@/server/connectors/readai";
import { signState, verifyState, threadToEvent, isAutomated, type GmailMessage } from "@/server/connectors/gmail";
import { alreadyDelivered, recordDelivery } from "@/server/webhooks";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { resetDb } from "./helpers";

describe("webhook signatures", () => {
  it("verifies GitHub HMAC signatures", async () => {
    process.env.GITHUB_WEBHOOK_SECRET = "gh-secret";
    const body = JSON.stringify({ action: "closed" });
    const sig = `sha256=${createHmac("sha256", "gh-secret").update(body).digest("hex")}`;
    expect(await verifyGithubSignature(body, sig)).toBe(true);
    expect(await verifyGithubSignature(body + " ", sig)).toBe(false);
    expect(await verifyGithubSignature(body, null)).toBe(false);
  });

  it("verifies Slack signatures and rejects replays", () => {
    process.env.SLACK_SIGNING_SECRET = "slack-secret";
    const ts = String(Math.floor(Date.now() / 1000));
    const body = "payload";
    const sig = `v0=${createHmac("sha256", "slack-secret").update(`v0:${ts}:${body}`).digest("hex")}`;
    expect(verifySlackSignature(body, ts, sig)).toBe(true);
    expect(verifySlackSignature(body, ts, sig, Date.now() + 10 * 60_000)).toBe(false);
    expect(verifySlackSignature("tampered", ts, sig)).toBe(false);
  });

  it("verifies HubSpot v3 signatures", () => {
    process.env.HUBSPOT_CLIENT_SECRET = "hs-secret";
    const ts = String(Date.now());
    const sig = createHmac("sha256", "hs-secret").update(`POSThttps://pulse.test/api/webhooks/hubspot[]${ts}`).digest("base64");
    expect(verifyHubspotSignature("POST", "https://pulse.test/api/webhooks/hubspot", "[]", ts, sig)).toBe(true);
    expect(verifyHubspotSignature("POST", "https://pulse.test/api/webhooks/hubspot", "[1]", ts, sig)).toBe(false);
  });

  it("binds Gmail OAuth state to the user and expires it", () => {
    process.env.AUTH_SECRET = "auth-secret";
    const state = signState("user_1");
    expect(verifyState(state)).toBe("user_1");
    expect(verifyState(state.replace("user_1", "user_2"))).toBeNull();
    expect(verifyState(state, 1000, Date.now() + 5000)).toBeNull();
  });
});

describe("github attribution", () => {
  it("uses real commit author emails and skips GitHub noreply addresses", () => {
    const c = (email: string | null) => ({ commit: { author: { email } } });
    expect(commitEmails([c("Dana@Example.com"), c("dana@example.com"), c("123+bot@users.noreply.github.com"), c(null)])).toEqual(["dana@example.com"]);
  });
});

describe("webhook delivery dedupe", () => {
  beforeEach(resetDb);
  it("records each delivery once", async () => {
    expect(await alreadyDelivered("GITHUB", "d-1")).toBe(false);
    await recordDelivery("GITHUB", "d-1");
    await recordDelivery("GITHUB", "d-1");
    expect(await alreadyDelivered("GITHUB", "d-1")).toBe(true);
  });
});

describe("normalisation", () => {
  it("parses a Read.ai meeting report", () => {
    const payload = ReadAiPayload.parse({
      session_id: "abc",
      title: "Customer sync",
      end_time: "2026-11-19T10:00:00Z",
      participants: [{ name: "Jo", email: "Jo@Customer.example" }],
      summary: "They agreed to a pilot.",
      action_items: [{ text: "Send plan" }],
      topics: ["Pilot"],
    });
    const ev = readAiEvent(payload);
    expect(ev).toMatchObject({ externalId: "readai:abc", kind: "readai.meeting", actors: [{ provider: "EMAIL", externalId: "jo@customer.example" }] });
    expect(ev.body).toContain("Send plan");
  });

  it("normalises a Gmail thread without attachments or quoted history", () => {
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    const ev = threadToEvent(
      "t1",
      [
        {
          id: "m1",
          internalDate: String(Date.parse("2026-11-19T10:00:00Z")),
          payload: {
            headers: [
              { name: "Subject", value: "Pilot" },
              { name: "From", value: "Jo <jo@customer.example>" },
              { name: "To", value: "me@pulse.test" },
            ],
            mimeType: "multipart/mixed",
            parts: [
              { mimeType: "text/plain", body: { data: b64("We're in.\n\nOn Tue, Me wrote:\n> old stuff") } },
              { mimeType: "application/pdf", filename: "contract.pdf", body: { data: b64("PDF") } },
            ],
          },
        },
      ],
      "me@pulse.test",
    )!;
    expect(ev.body).toContain("We're in.");
    expect(ev.body).not.toContain("old stuff");
    expect(ev.body).not.toContain("PDF");
    expect(ev.actors.map((a) => a.externalId).sort()).toEqual(["jo@customer.example", "me@pulse.test"]);
  });
});

describe("gmail noise", () => {
  const msg = (headers: Record<string, string>): GmailMessage => ({
    id: "m",
    internalDate: "0",
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  });
  it("skips newsletters and no-reply senders but keeps real conversations", () => {
    expect(isAutomated([msg({ From: "News <news@vendor.example>", "List-Unsubscribe": "<mailto:x>" })])).toBe(true);
    expect(isAutomated([msg({ From: "GitHub <notifications@github.com>" })])).toBe(true);
    expect(isAutomated([msg({ From: "no-reply@accounts.example" })])).toBe(true);
    expect(isAutomated([msg({ From: "Jo <jo@customer.example>" })])).toBe(false);
    // A real reply in an automated thread keeps the thread.
    expect(isAutomated([msg({ From: "no-reply@x.example" }), msg({ From: "Jo <jo@customer.example>" })])).toBe(false);
  });
});

describe("token encryption", () => {
  it("round-trips and detects tampering", () => {
    const enc = encryptSecret("token-123");
    expect(enc).not.toContain("token-123");
    expect(decryptSecret(enc)).toBe("token-123");
    const parts = enc.split(".");
    parts[3] = Buffer.from("x").toString("base64");
    expect(() => decryptSecret(parts.join("."))).toThrow();
  });
});

describe("Read.ai setup prompt", () => {
  it("carries the person's own webhook URL and never asks for the signing key to be pasted", async () => {
    const { readAiPrompt } = await import("@/app/(app)/settings/readai-setup");
    const prompt = readAiPrompt("https://flingi.example/api/webhooks/readai/abc123");
    expect(prompt).toContain("URL: https://flingi.example/api/webhooks/readai/abc123");
    expect(prompt).not.toMatch(/\{\{|paste it into Flingi/i);
    expect(prompt).toMatch(/Don't purchase anything/);
  });
});
