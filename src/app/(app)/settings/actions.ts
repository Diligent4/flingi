"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret, randomToken } from "@/lib/crypto";
import { Provider } from "@/generated/prisma/enums";
import { blackBoxAllowed, defaultVault, sendTestEnvelope, validateEndpoint, vaultKind } from "@/server/blackbox";
import { requireUserForAction } from "@/server/session";
import { reconcileSourceSuggestions, reconcileSuggestion } from "@/server/publishing";
import { blockedTerms, Detail, mentionsBlocked, parseRules, RuleList, setCompanyRules } from "@/server/rules";
import { handleIndex, withNames } from "@/server/people";
import { revokeGmail } from "@/server/connectors/gmail";
import { disconnectDirectory, holdsDirectoryGrant, syncDirectoryPhotos } from "@/server/google-directory";
import { revokeSlackToken } from "@/server/connectors/slack-dms";
import { linearWorkspace } from "@/server/connectors/linear";
import { jiraWorkspace, normalizeJiraSite } from "@/server/connectors/jira";
import { HttpError } from "@/server/connectors/http";
import { requestedSourceKeys } from "@/server/source-requests";
import { ambientEnabled, createAmbientToken, revokeAmbient } from "@/server/ambient";
import { BackfillError, cancelBackfill, DEFAULT_DAYS, MAX_DAYS, startBackfill } from "@/server/backfill";
import { env } from "@/lib/env";
import type { ActionResult } from "@/app/actions";
import { setVoice, Tone } from "@/server/voice";
import { linkGithubLogin, unlinkGithubLogin } from "@/server/github-people";
import { usesEnvCredentials } from "@/server/workspaces";

async function wrap<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong" };
  }
}

async function requireAdmin() {
  const user = await requireUserForAction();
  if (user.role !== "ADMIN") throw new Error("Only administrators can change sources");
  return user;
}

/** Creates (or returns) the employee's personal Read.ai webhook. */
export async function enableReadAiAction() {
  return wrap(async () => {
    const user = await requireUserForAction();
    let connection = await db.connection.findFirst({ where: { provider: "READAI", userId: user.id, isDemo: false } });
    if (!connection) {
      connection = await db.connection.create({
        data: { provider: "READAI", userId: user.id, label: `Read.ai (${user.name})`, webhookSecret: randomToken(24) },
      });
      await db.source.create({
        data: {
          connectionId: connection.id,
          provider: "READAI",
          externalId: `readai:${user.id}`,
          name: "My Read.ai meetings",
          policy: "REVIEW_WINDOW",
          visibility: "PRIVATE",
          accessDomain: `user:${user.id}`,
        },
      });
      await db.auditEvent.create({ data: { actorId: user.id, action: "connection.readai.created" } });
    }
    revalidatePath("/settings");
  });
}

/** Disconnecting deletes the connection and its private source records. Published posts keep their approved text. */
export async function disconnectAction(connectionId: string) {
  return wrap(async () => {
    const user = await requireUserForAction();
    const connection = await db.connection.findUnique({ where: { id: connectionId } });
    if (!connection) throw new Error("Connection not found");
    const isOwner = connection.userId === user.id;
    if (!isOwner && !(connection.userId === null && user.role === "ADMIN")) throw new Error("You can only disconnect your own accounts");
    if (connection.provider === "GMAIL" || connection.provider === "GCAL") {
      // Gmail, Calendar and the company directory share one Google grant, and revoking it ends all three:
      // only revoke when nothing else of this person's uses it.
      const sibling = await db.connection.findFirst({ where: { userId: connection.userId, provider: connection.provider === "GMAIL" ? "GCAL" : "GMAIL", isDemo: false } });
      if (!sibling && !(await holdsDirectoryGrant(connection.userId))) await revokeGmail(connection.refreshTokenEnc);
    }
    if (connection.provider === "SLACK" && connection.userId) await revokeSlackToken(connection.accessTokenEnc);
    const sources = await db.source.findMany({ where: { connectionId }, select: { id: true } });
    await db.connection.delete({ where: { id: connectionId } });
    for (const s of sources) await reconcileSourceSuggestions(s.id);
    await db.auditEvent.create({ data: { actorId: user.id, action: "connection.disconnected", data: { provider: connection.provider } } });
    revalidatePath("/settings");
  });
}

/** Reads the Google directory now instead of at the next update. */
export async function readGoogleDirectoryNowAction() {
  return wrap(async () => {
    await requireAdmin();
    const counts = await syncDirectoryPhotos();
    if (!counts) throw new Error("The Google directory isn't connected");
    revalidatePath("/settings");
    return counts;
  });
}

/** Stops reading people's pictures from the Google Workspace directory. */
export async function disconnectGoogleDirectoryAction() {
  return wrap(async () => {
    const admin = await requireAdmin();
    await disconnectDirectory(admin.id);
    revalidatePath("/settings");
  });
}

/**
 * Connects a work tracker (Linear or Jira) for the whole workspace: checks the credentials, stores them
 * encrypted on the workspace's connection, and adds each team or project as a source that needs approval
 * for every post. Running it again with new credentials replaces them and adds any new teams or projects.
 */
async function connectTracker(
  provider: "LINEAR" | "JIRA",
  label: string,
  secret: string,
  containers: Array<{ externalId: string; name: string; url: string | null; private?: boolean }>,
) {
  const admin = await requireAdmin();
  let connection = await db.connection.findFirst({ where: { provider, userId: null, isDemo: false } });
  const data = { status: "ACTIVE" as const, label, accessTokenEnc: encryptSecret(secret), lastError: null };
  connection = connection ? await db.connection.update({ where: { id: connection.id }, data }) : await db.connection.create({ data: { ...data, provider } });
  // Lots of projects usually means most are dormant: add them all, but only read the first few until an admin turns more on.
  const readAll = containers.length <= 10;
  let added = 0;
  for (const c of containers) {
    const existing = await db.source.findUnique({ where: { connectionId_externalId: { connectionId: connection.id, externalId: c.externalId } } });
    if (existing) continue;
    await db.source.create({
      data: {
        connectionId: connection.id,
        provider,
        externalId: c.externalId,
        name: c.name,
        url: c.url,
        policy: "MANUAL",
        visibility: "COMPANY",
        accessDomain: "company",
        stewardId: admin.id,
        // A private Linear team isn't company-wide reading: it's listed, but off until an admin decides.
        enabled: readAll && !c.private,
      },
    });
    added++;
  }
  await db.auditEvent.create({ data: { actorId: admin.id, action: `connection.${provider.toLowerCase()}.connected`, data: { found: containers.length, added } } });
  revalidatePath("/settings");
  return { found: containers.length, added, readAll };
}

const credentialError = (err: unknown, what: string) =>
  err instanceof HttpError && (err.status === 401 || err.status === 403) ? new Error(`${what} didn't accept those credentials`) : err;

export async function connectLinearAction(apiKey: string) {
  return wrap(async () => {
    await requireAdmin();
    const key = z.string().trim().min(10, "Paste a Linear API key").max(200).parse(apiKey);
    const ws = await linearWorkspace(key).catch((err) => {
      throw credentialError(err, "Linear");
    });
    return connectTracker(
      "LINEAR",
      `Linear (${ws.organization.name})`,
      key,
      ws.teams.nodes.map((t) => ({ externalId: `team:${t.id}`, name: `Linear: ${t.name}${t.private ? " (private)" : ""}`, private: t.private, url: `https://linear.app/${ws.organization.urlKey}/team/${t.key}` })),
    );
  });
}

const JiraInput = z.object({
  site: z.string().trim().min(2).max(200),
  email: z.string().trim().email("Enter the email of the Jira account the token belongs to"),
  token: z.string().trim().min(10, "Paste a Jira API token").max(500),
});

export async function connectJiraAction(input: z.infer<typeof JiraInput>) {
  return wrap(async () => {
    await requireAdmin();
    const j = JiraInput.parse(input);
    const creds = { site: normalizeJiraSite(j.site), email: j.email, token: j.token };
    const ws = await jiraWorkspace(creds).catch((err) => {
      throw credentialError(err, "Jira");
    });
    return connectTracker(
      "JIRA",
      `Jira (${new URL(creds.site).hostname})`,
      JSON.stringify(creds),
      ws.projects.map((p) => ({ externalId: `project:${p.key}`, name: `Jira: ${p.name}`, url: `${creds.site}/browse/${p.key}` })),
    );
  });
}

const AddSource = z.object({
  provider: z.enum(["GITHUB", "SLACK", "HUBSPOT"]),
  externalId: z.string().trim().min(1).max(200),
  name: z.string().trim().max(100).optional(),
  visibility: z.enum(["PUBLIC", "COMPANY", "RESTRICTED"]),
});

/** Administrators approve org-level sources. New sources start at "Manual approval required". */
export async function addSourceAction(input: z.infer<typeof AddSource>) {
  return wrap(async () => {
    const admin = await requireAdmin();
    const s = AddSource.parse(input);
    // These are read with the server's own tokens, which belong to the environment-configured workspace alone.
    if (!(await usesEnvCredentials())) throw new Error("This workspace can't add sources that use the server's credentials");
    if (s.provider === "GITHUB" && !/^[\w.-]+\/[\w.-]+$/.test(s.externalId)) throw new Error("Use the owner/repository form");
    let connection = await db.connection.findFirst({ where: { provider: s.provider, userId: null, isDemo: false } });
    connection ??= await db.connection.create({ data: { provider: s.provider, label: `${s.provider} (server credentials)` } });
    await db.source.create({
      data: {
        connectionId: connection.id,
        provider: s.provider,
        externalId: s.provider === "HUBSPOT" ? `pipeline:${s.externalId}` : s.externalId,
        name: s.name || s.externalId,
        url: s.provider === "GITHUB" ? `https://github.com/${s.externalId}` : null,
        policy: "MANUAL",
        visibility: s.provider === "HUBSPOT" ? "RESTRICTED" : s.visibility,
        accessDomain: s.provider === "HUBSPOT" ? "crm" : s.visibility === "PUBLIC" ? "public" : "company",
        stewardId: admin.id,
      },
    });
    await db.auditEvent.create({ data: { actorId: admin.id, action: "source.added", data: s } });
    revalidatePath("/settings");
  });
}

export async function updateSourceAction(sourceId: string, policy: string, enabled: boolean) {
  return wrap(async () => {
    const admin = await requireAdmin();
    const choice = z.enum(["IMMEDIATE", "REVIEW_WINDOW", "MANUAL", "EXCLUDED", "ARCHIVE_ONLY"]).parse(policy);
    const source = await db.source.findUnique({ where: { id: sourceId } });
    if (!source) throw new Error("Source not found");
    // "Black Box only" sits in the same menu, but it's its own switch: the publishing policy underneath is kept.
    if (choice === "ARCHIVE_ONLY") {
      await db.source.update({ where: { id: sourceId }, data: { archiveOnly: true, enabled: z.boolean().parse(enabled) } });
      await db.auditEvent.create({ data: { actorId: admin.id, action: "source.archive_only", data: { sourceId, archiveOnly: true } } });
      await reconcileSourceSuggestions(sourceId);
      revalidatePath("/settings");
      return;
    }
    const p = choice;
    if (source.archiveOnly) await db.source.update({ where: { id: sourceId }, data: { archiveOnly: false } });
    // Personal sources can't be opened up to immediate publishing by anyone.
    if (source.accessDomain.startsWith("user:") && p === "IMMEDIATE") throw new Error("Personal sources can't publish immediately");
    // Someone's direct messages always wait for their own OK.
    if (source.provider === "SLACK" && source.accessDomain.startsWith("user:") && p !== "MANUAL" && p !== "EXCLUDED") {
      throw new Error("Direct messages always wait for the person's approval");
    }
    await db.source.update({ where: { id: sourceId }, data: { policy: p, enabled: z.boolean().parse(enabled) } });
    await db.auditEvent.create({ data: { actorId: admin.id, action: "source.policy_changed", data: { sourceId, policy: p, enabled } } });
    await reconcileSourceSuggestions(sourceId);
    revalidatePath("/settings");
  });
}

/**
 * Your own connection (Gmail, Calendar, Slack DMs, Read.ai) has two switches: Digest (draft stories
 * from it for you to review) and Black Box (keep raw copies in your vault). With both off it's paused
 * and not read at all.
 */
export async function setMySourceUseAction(sourceId: string, use: { digest: boolean; blackBox: boolean }) {
  return wrap(async () => {
    const user = await requireUserForAction();
    const u = z.object({ digest: z.boolean(), blackBox: z.boolean() }).parse(use);
    const source = await db.source.findUnique({ where: { id: z.string().parse(sourceId) } });
    if (!source || source.accessDomain !== `user:${user.id}`) throw new Error("You can only change your own sources");
    await db.source.update({
      where: { id: source.id },
      data: { archiveOnly: !u.digest, blackBox: u.blackBox, enabled: u.digest || u.blackBox },
    });
    // Records already waiting for this person's vault from this source are withdrawn with the switch.
    if (!u.blackBox) {
      const events = await db.sourceEvent.findMany({ where: { sourceId: source.id }, select: { id: true } });
      await db.vaultDelivery.deleteMany({ where: { userId: user.id, status: "PENDING", sourceEventId: { in: events.map((e) => e.id) } } });
    }
    await db.auditEvent.create({ data: { actorId: user.id, action: "source.use_changed", data: { sourceId: source.id, ...u } } });
    await reconcileSourceSuggestions(source.id);
    revalidatePath("/settings");
  });
}

/**
 * Pairs a computer running Diligent4 Ambient: a new token for its Black Box sweep to send status pings
 * with. The token is returned once, inside the config snippet, and only its hash is kept.
 */
export async function pairAmbientAction() {
  return wrap(async () => {
    const user = await requireUserForAction();
    if (!ambientEnabled()) throw new Error("Diligent4 Ambient isn't switched on for this server");
    if (user.isDemo) throw new Error("Demo people can't pair a computer");
    const { token, id } = await createAmbientToken(user.id);
    await db.auditEvent.create({ data: { actorId: user.id, action: "connection.ambient.paired", data: { tokenId: id } } });
    revalidatePath("/settings");
    return { token, appUrl: env.appUrl };
  });
}

/** Unpairs every computer: their tokens stop working and Flingi forgets them. Nothing in the vault changes. */
export async function unpairAmbientAction() {
  return wrap(async () => {
    const user = await requireUserForAction();
    const removed = await revokeAmbient(user.id);
    await db.auditEvent.create({ data: { actorId: user.id, action: "connection.ambient.unpaired", data: removed } });
    revalidatePath("/settings");
    return removed;
  });
}

/** "I want this" on a channel Flingi doesn't read yet. Recorded once per person and channel. */
export async function requestSourceAction(key: string, choice?: string) {
  return wrap(async () => {
    const user = await requireUserForAction();
    const { UPCOMING_SOURCES } = await import("@/lib/upcoming-sources");
    const k = z.enum(UPCOMING_SOURCES.map((s) => s.key) as [string, ...string[]]).parse(key);
    const c = z.string().trim().max(60).optional().parse(choice);
    if ((await requestedSourceKeys(user.id)).has(k)) return;
    await db.auditEvent.create({ data: { actorId: user.id, action: "source.requested", data: { key: k, ...(c ? { choice: c } : {}) } } });
    revalidatePath("/settings");
  });
}

/** Cancels a channel that's still being set up. The request history stays in the audit log. */
export async function withdrawSourceRequestAction(key: string) {
  return wrap(async () => {
    const user = await requireUserForAction();
    const k = z.string().max(40).parse(key);
    if (!(await requestedSourceKeys(user.id)).has(k)) return;
    await db.auditEvent.create({ data: { actorId: user.id, action: "source.request_withdrawn", data: { key: k } } });
    revalidatePath("/settings");
  });
}


/** House voice: tone plus inside jokes, one per line. */
export async function updateVoiceAction(tone: string, loreText: string) {
  return wrap(async () => {
    const admin = await requireAdmin();
    const lore = loreText
      .split("\n")
      .map((l) => l.trim().replace(/^[-*]\s*/, ""))
      .filter(Boolean);
    await setVoice({ tone: Tone.parse(tone), lore }, admin.id);
    await db.auditEvent.create({ data: { actorId: admin.id, action: "voice.updated", data: { tone, entries: lore.length } } });
    revalidatePath("/settings");
  });
}

/**
 * Drafts that haven't gone out yet are re-checked when rules change, so a story
 * that mentions something now ruled out is held for approval instead of
 * sharing on schedule.
 */
async function holdDraftsBreaking(rules: string[], ownerId?: string) {
  const terms = blockedTerms(rules);
  if (terms.length === 0) return 0;
  const drafts = await db.suggestion.findMany({
    where: { status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] }, ...(ownerId ? { ownerId } : {}) },
    select: { id: true, headline: true, summary: true, body: true, whyItMatters: true, visual: true, ruleFlags: true },
  });
  let held = 0;
  // Drafts can @mention people; a rule naming them must catch the handle too.
  const known = drafts.some((d) => [d.headline, d.summary, d.body, d.whyItMatters ?? ""].some((t) => t.includes("@"))) ? await handleIndex() : new Map();
  for (const d of drafts) {
    if (!mentionsBlocked(withNames([d.headline, d.summary, d.body, d.whyItMatters ?? "", JSON.stringify(d.visual ?? {})], known), terms).length) continue;
    if (!d.ruleFlags.includes("breaks a rule")) {
      await db.suggestion.update({ where: { id: d.id }, data: { ruleFlags: [...d.ruleFlags, "breaks a rule"] } });
    }
    await reconcileSuggestion(d.id);
    held++;
  }
  return held;
}

export async function updateMyStoryRulesAction(detail: string, rulesText: string) {
  return wrap(async () => {
    const user = await requireUserForAction();
    const storyRules = RuleList.parse(parseRules(rulesText));
    await db.user.update({ where: { id: user.id }, data: { privateDetail: Detail.parse(detail), storyRules } });
    await db.auditEvent.create({ data: { actorId: user.id, action: "rules.personal.updated", data: { detail, rules: storyRules.length } } });
    const held = await holdDraftsBreaking(storyRules, user.id);
    revalidatePath("/settings");
    revalidatePath("/digest");
    return { held };
  });
}

export async function updateCompanyRulesAction(rulesText: string) {
  return wrap(async () => {
    const admin = await requireAdmin();
    const rules = RuleList.parse(parseRules(rulesText));
    await setCompanyRules(rules, admin.id);
    await db.auditEvent.create({ data: { actorId: admin.id, action: "rules.company.updated", data: { rules: rules.length } } });
    const held = await holdDraftsBreaking(rules);
    revalidatePath("/settings");
    revalidatePath("/digest");
    return { held };
  });
}

const NOT_ON_LIST = "Black Box is limited to people an administrator has added during this trial. Ask an administrator to add you.";

const BlackBoxInput = z.object({
  enabled: z.boolean(),
  /**
   * Which vault: "company" (the company vault, clears any address and token of their own) or "own" (the
   * address and token below). Left out, an empty address and token keep what's saved, and switching on with
   * nothing saved uses the company vault when there is one.
   */
  vault: z.enum(["company", "own"]).optional(),
  endpoint: z.string().trim().max(500),
  /** Empty keeps the stored token. */
  token: z.string().trim().max(500),
  includeTeam: z.boolean(),
  excludedProviders: z.array(z.enum(Object.values(Provider) as [Provider, ...Provider[]])).max(50),
});

const NEEDS_VAULT = "Add your vault's address and ingest token to turn the Black Box on";

/** The person's own Black Box vault: where raw copies of their records go. Separate from the feed. */
export async function saveBlackBoxAction(input: z.infer<typeof BlackBoxInput>) {
  return wrap(async () => {
    const user = await requireUserForAction();
    const b = BlackBoxInput.parse(input);
    // Switching off is always allowed; anything else needs a place on the phase-0 list.
    if (!blackBoxAllowed(user) && (b.enabled || b.endpoint || b.token || b.vault)) throw new Error(NOT_ON_LIST);
    const existing = await db.blackBoxArchive.findUnique({ where: { userId: user.id } });
    const dflt = await defaultVault();
    let endpoint: string | null;
    let tokenEnc: string | null;
    if (b.vault === "company") {
      if (!dflt) throw new Error("There's no company vault to use; add your own vault's address and token");
      endpoint = null;
      tokenEnc = null;
    } else {
      // Switching off without an address (e.g. from the trial-only notice) keeps the saved one.
      endpoint = b.endpoint ? validateEndpoint(b.endpoint) : b.enabled ? null : (existing?.endpoint ?? null);
      tokenEnc = b.token ? encryptSecret(b.token) : (existing?.tokenEnc ?? null);
    }
    const kind = vaultKind({ endpoint, tokenEnc }, dflt !== null);
    // Nothing of their own uses the company vault, unless they asked for their own.
    if (b.enabled && (kind === null || (kind === "company" && b.vault === "own"))) throw new Error(NEEDS_VAULT);
    const data = { enabled: b.enabled, endpoint, tokenEnc, includeTeam: b.includeTeam, excludedProviders: b.excludedProviders, lastError: null };
    await db.blackBoxArchive.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
    // Turning it off withdraws everything not yet delivered.
    const withdrawn = b.enabled ? 0 : (await db.vaultDelivery.deleteMany({ where: { userId: user.id, status: "PENDING" } })).count;
    await db.auditEvent.create({
      data: {
        actorId: user.id,
        action: "blackbox.updated",
        data: {
          enabled: b.enabled,
          vault: kind ?? "none",
          includeTeam: b.includeTeam,
          excluded: b.excludedProviders,
          tokenChanged: Boolean(b.token),
          withdrawn,
        },
      },
    });
    revalidatePath("/settings");
    return { withdrawn };
  });
}

/**
 * Sends one test envelope with the entered (or stored) address and token. With no address it tests the
 * company vault. The company token is only ever sent to the company vault.
 */
export async function testBlackBoxAction(endpointInput: string, tokenInput: string) {
  return wrap(async () => {
    const user = await requireUserForAction();
    if (!blackBoxAllowed(user)) throw new Error(NOT_ON_LIST);
    const endpointText = z.string().trim().max(500).parse(endpointInput);
    let token = z.string().trim().max(500).parse(tokenInput);
    if (!endpointText) {
      const dflt = await defaultVault();
      if (!dflt || token) throw new Error("Enter your vault's address first");
      const res = await sendTestEnvelope(dflt.endpoint, dflt.token, user.id);
      return { evidenceId: res.evidence_id };
    }
    const endpoint = validateEndpoint(endpointText);
    if (!token) {
      const existing = await db.blackBoxArchive.findUnique({ where: { userId: user.id } });
      if (!existing?.tokenEnc) throw new Error("Enter the ingest token first");
      token = decryptSecret(existing.tokenEnc);
    }
    const res = await sendTestEnvelope(endpoint, token, user.id);
    return { evidenceId: res.evidence_id };
  });
}

/**
 * "Fill in the last N days": re-reads this person's Black Box sources over past days, for their vault only
 * (administrators can include company sources, which go to every opted-in vault as usual). Runs in the
 * background; nothing it reads becomes a story.
 */
export async function startBackfillAction(days: number, includeCompany: boolean) {
  return wrap(async () => {
    const user = await requireUserForAction();
    if (!blackBoxAllowed(user)) throw new Error(NOT_ON_LIST);
    const d = z.number().int().min(1).max(MAX_DAYS).catch(DEFAULT_DAYS).parse(days);
    try {
      const res = await startBackfill(user, { days: d, includeCompany: z.boolean().parse(includeCompany) });
      revalidatePath("/settings");
      return res;
    } catch (err) {
      if (err instanceof BackfillError) throw new Error(err.message);
      throw err;
    }
  });
}

export async function cancelBackfillAction() {
  return wrap(async () => {
    const user = await requireUserForAction();
    await cancelBackfill(user.id);
    revalidatePath("/settings");
  });
}

/** Administrators let anyone keep a Black Box, or take it away. Administrators themselves always may. */
export async function setBlackBoxAccessAction(userId: string, allowed: boolean) {
  return wrap(async () => {
    const admin = await requireAdmin();
    const target = await db.user.findUnique({ where: { id: z.string().min(1).parse(userId) } });
    if (!target) throw new Error("Person not found");
    if (target.role === "ADMIN") throw new Error("Administrators can always keep a Black Box");
    const grant = z.boolean().parse(allowed);
    await db.user.update({
      where: { id: target.id },
      data: grant ? { blackBoxGrantedAt: target.blackBoxGrantedAt ?? new Date(), blackBoxGrantedById: target.blackBoxGrantedById ?? admin.id } : { blackBoxGrantedAt: null, blackBoxGrantedById: null },
    });
    // Taking access away withdraws everything not yet delivered; their settings stay for if it's granted again.
    const withdrawn = grant ? 0 : (await db.vaultDelivery.deleteMany({ where: { userId: target.id, status: "PENDING" } })).count;
    await db.auditEvent.create({ data: { actorId: admin.id, action: grant ? "blackbox.access.granted" : "blackbox.access.revoked", data: { userId: target.id, withdrawn } } });
    revalidatePath("/settings");
    return { withdrawn };
  });
}

/** Administrators link a GitHub username to someone who has joined, and credit them with work already collected. */
export async function linkGithubLoginAction(login: string, userId: string) {
  return wrap(async () => {
    const admin = await requireAdmin();
    const result = await linkGithubLogin(z.string().max(60).parse(login), z.string().min(1).parse(userId), admin.id);
    revalidatePath("/settings");
    revalidatePath("/digest");
    revalidatePath("/");
    return result;
  });
}

export async function unlinkGithubLoginAction(login: string) {
  return wrap(async () => {
    const admin = await requireAdmin();
    await unlinkGithubLogin(z.string().max(60).parse(login), admin.id);
    revalidatePath("/settings");
  });
}
