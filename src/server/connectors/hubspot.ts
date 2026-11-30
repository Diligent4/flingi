import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";

/**
 * HubSpot connector: deal stage changes and notes on deals.
 *
 * Auth: HUBSPOT_TOKEN, a private app token with crm.objects.deals.read,
 * crm.objects.companies.read, crm.objects.owners.read and
 * crm.objects.notes.read (or "sales-email-read"-free equivalents).
 * Each event is attributed to the deal owner (matched by email) and is private
 * to them until approved. Customer identity comes from the associated
 * company's domain, a verified identifier.
 */

const API = "https://api.hubapi.com";

async function hs<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = process.env.HUBSPOT_TOKEN;
  if (!token) throw new Error("HUBSPOT_TOKEN is not set");
  return fetchJson<T>(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } }, { label: "HubSpot" });
}

/** HubSpot v3 webhook signature: base64(HMAC-SHA256(secret, method + uri + body + timestamp)). */
export function verifyHubspotSignature(method: string, uri: string, rawBody: string, timestamp: string | null, signature: string | null, now = Date.now()) {
  const secret = process.env.HUBSPOT_CLIENT_SECRET;
  if (!secret || !timestamp || !signature) return false;
  if (Math.abs(now - Number(timestamp)) > 5 * 60 * 1000) return false;
  const expected = createHmac("sha256", secret).update(`${method}${uri}${rawBody}${timestamp}`).digest("base64");
  return safeEqual(expected, signature);
}

interface Deal {
  id: string;
  properties: Record<string, string | null>;
  propertiesWithHistory?: Record<string, Array<{ value: string; timestamp: string; sourceType?: string }>>;
}

const ownerCache = new Map<string, string | null>();
async function ownerEmail(ownerId: string | null | undefined) {
  if (!ownerId) return null;
  if (!ownerCache.has(ownerId)) {
    const o = await hs<{ email?: string }>(`/crm/v3/owners/${ownerId}`).catch(() => ({ email: undefined }));
    ownerCache.set(ownerId, o.email?.toLowerCase() ?? null);
  }
  return ownerCache.get(ownerId) ?? null;
}

async function companyDomains(dealId: string): Promise<string[]> {
  const assoc = await hs<{ results: Array<{ toObjectId: number }> }>(`/crm/v4/objects/deals/${dealId}/associations/companies`).catch(() => ({ results: [] }));
  const domains: string[] = [];
  for (const a of assoc.results.slice(0, 3)) {
    const c = await hs<{ properties: { domain?: string } }>(`/crm/v3/objects/companies/${a.toObjectId}?properties=domain`).catch(() => null);
    if (c?.properties.domain) domains.push(c.properties.domain.toLowerCase().replace(/^www\./, ""));
  }
  return domains;
}

let stageLabels: Map<string, string> | null = null;
async function stageLabel(pipelineId: string | null, stageId: string) {
  if (!stageLabels) {
    stageLabels = new Map();
    const pipelines = await hs<{ results: Array<{ id: string; stages: Array<{ id: string; label: string }> }> }>(`/crm/v3/pipelines/deals`).catch(() => ({ results: [] }));
    for (const p of pipelines.results) for (const s of p.stages) stageLabels.set(`${p.id}:${s.id}`, s.label);
  }
  return stageLabels.get(`${pipelineId}:${stageId}`) ?? stageId;
}

export const hubspotConnector: Connector = {
  provider: "HUBSPOT",
  requirements: ["HUBSPOT_TOKEN (private app with read access to deals, companies, owners and notes)", "HUBSPOT_CLIENT_SECRET for webhook signatures (optional)"],
  configured: () => Boolean(process.env.HUBSPOT_TOKEN),

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    const cursor = (source.syncCursor as { since?: number } | null) ?? {};
    // First sync looks back two weeks: deal stages change rarely.
    const since = cursor.since ?? Date.now() - 14 * 24 * 3600 * 1000;
    const startedAt = Date.now();
    const { events } = await readDeals(source, since, null, 1);
    return { events, cursor: { since: startedAt } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    // Deals modified since the window began (a deal's last change can come later), paged, with
    // only the stage changes and notes inside the window.
    return readDeals(source, since.getTime(), until.getTime(), 10);
  },
};

/** Stage changes and notes from [since, until) on deals modified since `since`; one page of 50 deals per `pages`. */
async function readDeals(source: SourceWithConnection, since: number, until: number | null, pages: number): Promise<WindowResult> {
  const pipelineId = source.externalId.replace(/^pipeline:/, "");
  const inRange = (t: number) => t >= since && (until === null || t < until);
  const deals: Deal[] = [];
  let after: string | undefined;
  for (let page = 0; page < pages; page++) {
    const search = await hs<{ results: Deal[]; paging?: { next?: { after?: string } } }>(`/crm/v3/objects/deals/search`, {
      method: "POST",
      body: JSON.stringify({
        filterGroups: [
          {
            filters: [
              { propertyName: "hs_lastmodifieddate", operator: "GTE", value: String(since) },
              ...(pipelineId && pipelineId !== "all" ? [{ propertyName: "pipeline", operator: "EQ", value: pipelineId }] : []),
            ],
          },
        ],
        properties: ["dealname", "dealstage", "pipeline", "hubspot_owner_id", "closedate"],
        limit: 50,
        ...(after ? { after } : {}),
      }),
    });
    deals.push(...search.results);
    after = search.paging?.next?.after;
    if (!after) break;
  }

  const events: NormalizedEvent[] = [];
  for (const d of deals) {
    const full = await hs<Deal>(`/crm/v3/objects/deals/${d.id}?properties=dealname,dealstage,pipeline,hubspot_owner_id&propertiesWithHistory=dealstage`);
    const history = (full.propertiesWithHistory?.dealstage ?? []).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const owner = await ownerEmail(full.properties.hubspot_owner_id);
    const domains = await companyDomains(d.id);
    for (let i = 0; i < history.length; i++) {
      const change = history[i];
      if (!inRange(Date.parse(change.timestamp))) continue;
      const from = i > 0 ? await stageLabel(full.properties.pipeline, history[i - 1].value) : "(new deal)";
      const to = await stageLabel(full.properties.pipeline, change.value);
      events.push({
        provider: "HUBSPOT",
        externalId: `hubspot:deal/${d.id}:stage/${change.value}:${Date.parse(change.timestamp)}`,
        kind: "hubspot.deal_stage",
        occurredAt: new Date(change.timestamp),
        title: `Deal stage changed: ${full.properties.dealname ?? d.id}`,
        url: null,
        body: `Deal: ${full.properties.dealname}\nStage: ${from} -> ${to}\nCompany domain: ${domains.join(", ") || "unknown"}`,
        actors: owner ? [{ provider: "EMAIL", externalId: owner }] : [],
        owner: owner ? { provider: "EMAIL", externalId: owner } : undefined,
        entityRefs: [`hubspot:deal:${d.id}`, ...domains.map((dm) => `customer:domain:${dm}`)],
        payload: { dealId: d.id, stage: change.value },
        raw: { deal: full, change, domains },
      });
    }

    const notes = await hs<{ results: Array<{ toObjectId: number }> }>(`/crm/v4/objects/deals/${d.id}/associations/notes`).catch(() => ({ results: [] }));
    for (const n of notes.results.slice(0, 5)) {
      const note = await hs<{ id: string; properties: { hs_note_body?: string; hs_timestamp?: string; hubspot_owner_id?: string } }>(
        `/crm/v3/objects/notes/${n.toObjectId}?properties=hs_note_body,hs_timestamp,hubspot_owner_id`,
      ).catch(() => null);
      if (!note?.properties.hs_note_body || !inRange(Date.parse(note.properties.hs_timestamp ?? "0"))) continue;
      const noteOwner = (await ownerEmail(note.properties.hubspot_owner_id)) ?? owner;
      events.push({
        provider: "HUBSPOT",
        externalId: `hubspot:note/${note.id}`,
        kind: "hubspot.note",
        occurredAt: new Date(note.properties.hs_timestamp ?? Date.now()),
        title: `Note on ${full.properties.dealname ?? "deal"}`,
        url: null,
        body: truncate(note.properties.hs_note_body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), 6000),
        actors: noteOwner ? [{ provider: "EMAIL", externalId: noteOwner }] : [],
        owner: noteOwner ? { provider: "EMAIL", externalId: noteOwner } : undefined,
        entityRefs: [`hubspot:deal:${d.id}`, ...domains.map((dm) => `customer:domain:${dm}`)],
        payload: { dealId: d.id, noteId: note.id },
        raw: { note, dealId: d.id, domains },
      });
    }
  }
  return { events, truncated: Boolean(after) };
}
