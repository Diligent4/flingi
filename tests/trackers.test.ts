import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { ingestEvents } from "@/server/pipeline/ingest";
import type { ModelEvent, StoryModel } from "@/server/ai/model";
import { makeSource, makeUser, resetDb } from "./helpers";
import { issueKind, issueToEvent, linkedPullRequests, projectUpdateToEvent, type LinearIssue } from "@/server/connectors/linear";
import { adfText, jiraIssueToEvent, jiraKind, normalizeJiraSite, type JiraIssue } from "@/server/connectors/jira";
import { meetingToEvent, type CalendarEvent } from "@/server/connectors/gcal";
import { readState, signState, verifyState } from "@/server/connectors/gmail";
import { groupBySharedRefs, runPipeline } from "@/server/pipeline/process";

const since = Date.parse("2026-11-20T00:00:00Z");

const issue = (over: Partial<LinearIssue> = {}): LinearIssue => ({
  id: "iss_1",
  identifier: "ENG-42",
  title: "Retries resume from the last finished step",
  description: "Customers saw duplicate emails.",
  url: "https://linear.app/acme/issue/ENG-42",
  priority: 3,
  priorityLabel: "Medium",
  createdAt: "2026-11-18T09:00:00Z",
  completedAt: "2026-11-21T15:00:00Z",
  state: { name: "Done", type: "completed" },
  assignee: { email: "Dana@Acme.io", name: "Dana" },
  creator: { email: "sam@acme.io", name: "Sam" },
  labels: { nodes: [] },
  project: { id: "proj_1", name: "Reliability" },
  team: { key: "ENG", name: "Engineering" },
  attachments: { nodes: [] },
  ...over,
});

describe("Linear", () => {
  it("only keeps completed issues that mattered", () => {
    expect(issueKind(issue(), since)).toBeNull();
    expect(issueKind(issue({ priority: 2 }), since)).toBe("linear.issue_completed");
    expect(issueKind(issue({ labels: { nodes: [{ name: "Customer-Reported" }] } }), since, ["customer-reported"])).toBe("linear.issue_completed");
    // Completed before the window, or cancelled rather than done.
    expect(issueKind(issue({ priority: 1, completedAt: "2026-11-19T00:00:00Z" }), since)).toBeNull();
    expect(issueKind(issue({ priority: 1, state: { name: "Canceled", type: "canceled" } }), since)).toBeNull();
  });

  it("records urgent issues as they're opened", () => {
    expect(issueKind(issue({ priority: 1, completedAt: null, state: { name: "Todo", type: "unstarted" }, createdAt: "2026-11-21T08:00:00Z" }), since)).toBe("linear.issue_urgent");
    expect(issueKind(issue({ priority: 2, completedAt: null, createdAt: "2026-11-21T08:00:00Z" }), since)).toBeNull();
  });

  it("links an issue to the GitHub pull requests attached to it, so they become one story", () => {
    expect(linkedPullRequests(["https://github.com/acme/relay/pull/88", "https://github.com/acme/relay/issues/3", "https://example.com"])).toEqual(["github:pr:acme/relay#88"]);
    const ev = issueToEvent(issue({ priority: 1, attachments: { nodes: [{ url: "https://github.com/acme/relay/pull/88" }] } }), "linear.issue_completed");
    expect(ev.entityRefs).toEqual(["linear:issue:ENG-42", "linear:project:proj_1", "github:pr:acme/relay#88"]);
    // Company work: no owner (that would wall it off from the pull request), the assignee first among the people.
    expect(ev.owner).toBeUndefined();
    expect(ev.actors[0]).toEqual({ provider: "EMAIL", externalId: "dana@acme.io" });
    expect(ev.occurredAt.toISOString()).toBe("2026-11-21T15:00:00.000Z");

    const pr = { id: "pr", entityRefs: ["github:pr:acme/relay#88"], occurredAt: new Date("2026-11-21T14:00:00Z") };
    const lin = { id: "lin", entityRefs: ev.entityRefs, occurredAt: ev.occurredAt };
    expect(groupBySharedRefs([pr, lin])).toEqual([["pr", "lin"]]);
  });

  it("turns a project update into a record with its health", () => {
    const ev = projectUpdateToEvent({
      id: "pu_1",
      body: "Beta is out to three customers.",
      health: "atRisk",
      createdAt: "2026-11-21T10:00:00Z",
      url: "https://linear.app/acme/project/reliability/updates",
      user: { email: "dana@acme.io", name: "Dana" },
      project: { id: "proj_1", name: "Reliability", url: "https://linear.app/acme/project/reliability", targetDate: "2026-12-15", teams: { nodes: [{ id: "t1" }] } },
    });
    expect(ev.title).toBe("Project update: Reliability (at risk)");
    expect(ev.body).toContain("Target date: 2026-12-15");
    expect(ev.entityRefs).toEqual(["linear:project:proj_1"]);
  });
});

const jiraIssue = (over: Partial<JiraIssue["fields"]> = {}): JiraIssue => ({
  id: "10001",
  key: "OPS-7",
  fields: {
    summary: "Move billing to the new provider",
    description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Cut over on Friday." }] }, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Freeze invoices" }] }] }] }] },
    created: "2026-11-10T09:00:00.000+0000",
    resolutiondate: "2026-11-21T12:00:00.000+0000",
    status: { name: "Done", statusCategory: { key: "done" } },
    priority: { name: "Medium" },
    issuetype: { name: "Task", hierarchyLevel: 0 },
    assignee: { accountId: "abc", displayName: "Lee" },
    labels: [],
    ...over,
  },
});

describe("Jira", () => {
  it("only accepts Jira Cloud sites", () => {
    expect(normalizeJiraSite("acme")).toBe("https://acme.atlassian.net");
    expect(normalizeJiraSite("https://Acme.atlassian.net/jira/software/projects")).toBe("https://acme.atlassian.net");
    expect(() => normalizeJiraSite("https://169.254.169.254")).toThrow();
    expect(() => normalizeJiraSite("acme.atlassian.net.evil.com")).toThrow();
  });

  it("keeps finished epics, important finished issues and new top-priority issues", () => {
    expect(jiraKind(jiraIssue(), since)).toBeNull();
    expect(jiraKind(jiraIssue({ issuetype: { name: "Epic", hierarchyLevel: 1 } }), since)).toBe("jira.epic_done");
    expect(jiraKind(jiraIssue({ priority: { name: "High" } }), since)).toBe("jira.issue_done");
    expect(jiraKind(jiraIssue({ labels: ["Incident"] }), since, ["incident"])).toBe("jira.issue_done");
    // Closed without the work happening.
    expect(jiraKind(jiraIssue({ priority: { name: "High" }, resolution: { name: "Won't Do" } }), since)).toBeNull();
    expect(jiraKind(jiraIssue({ issuetype: { name: "Epic", hierarchyLevel: 1 }, resolution: { name: "Duplicate" } }), since)).toBeNull();
    expect(jiraKind(jiraIssue({ priority: { name: "Highest" }, resolutiondate: null, status: { name: "To Do", statusCategory: { key: "new" } }, created: "2026-11-21T08:00:00.000+0000" }), since)).toBe("jira.issue_urgent");
  });

  it("reads descriptions and falls back to account ids when emails are hidden", () => {
    expect(adfText(jiraIssue().fields.description)).toBe("Cut over on Friday.\nFreeze invoices\n");
    const ev = jiraIssueToEvent(jiraIssue({ parent: { key: "OPS-1" } }), "jira.issue_done", "acme.atlassian.net");
    expect(ev.url).toBe("https://acme.atlassian.net/browse/OPS-7");
    expect(ev.actors).toEqual([{ provider: "JIRA", externalId: "abc" }]);
    expect(ev.entityRefs).toEqual(["jira:issue:OPS-7", "jira:issue:OPS-1"]);
  });
});

const meeting = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "ev1",
  iCalUID: "abc@google.com",
  status: "confirmed",
  summary: "Kestrel onboarding",
  description: "<p>Agenda</p><ul><li>SSO</li></ul>",
  start: { dateTime: "2026-11-21T10:00:00Z" },
  end: { dateTime: "2026-11-21T10:45:00Z" },
  organizer: { email: "maya@acme.io", self: true },
  attendees: [
    { email: "maya@acme.io", self: true, organizer: true, responseStatus: "accepted" },
    { email: "jo@kestrel.io", displayName: "Jo", responseStatus: "accepted" },
    { email: "room-4@resource.calendar.google.com", resource: true, responseStatus: "accepted" },
  ],
  ...over,
});
const ctx = { ownerUserId: "u1", ownerEmail: "maya@acme.io", companyDomains: ["acme.io"], now: Date.parse("2026-11-22T00:00:00Z") };

describe("Google Calendar", () => {
  it("records past meetings with people from outside the company", () => {
    const ev = meetingToEvent(meeting(), ctx)!;
    expect(ev.externalId).toBe("gcal:u1:ev1");
    expect(ev.kind).toBe("gcal.meeting");
    expect(ev.url).toBeNull();
    expect(ev.actors.map((a) => a.externalId)).toEqual(["maya@acme.io", "jo@kestrel.io"]);
    expect(ev.payload?.externalDomains).toEqual(["kestrel.io"]);
    expect(ev.body).toContain("Agenda");
    expect(ev.body).not.toContain("<p>");
    expect(ev.entityRefs).toEqual(["gcal:ical:abc@google.com"]);
  });

  it("skips what isn't a customer meeting the person took part in", () => {
    const internal = meeting({ attendees: [{ email: "maya@acme.io", self: true }, { email: "sam@acme.io" }] });
    const personal = meeting({ attendees: [{ email: "maya@acme.io", self: true }, { email: "old.friend@gmail.com" }] });
    const declined = meeting({ organizer: { email: "jo@kestrel.io" }, attendees: [{ email: "maya@acme.io", self: true, responseStatus: "declined" }, { email: "jo@kestrel.io" }] });
    for (const ev of [
      internal,
      personal,
      declined,
      meeting({ visibility: "private" }),
      meeting({ status: "cancelled" }),
      meeting({ eventType: "focusTime" }),
      meeting({ recurringEventId: "series" }),
      meeting({ start: { date: "2026-11-21" }, end: { date: "2026-11-22" } }),
      meeting({ end: { dateTime: "2026-11-23T10:00:00Z" } }),
    ]) {
      expect(meetingToEvent(ev, ctx)).toBeNull();
    }
  });
});

describe("Google consent state", () => {
  it("says whether a consent was for Gmail or Calendar, and Gmail's check ignores Calendar states", () => {
    process.env.AUTH_SECRET = "test-secret";
    const cal = signState("user_1", Date.now(), "calendar");
    expect(readState(cal)).toEqual({ userId: "user_1", purpose: "calendar" });
    expect(verifyState(cal)).toBeNull();
    expect(readState(cal.replace("calendar", "gmail"))).toBeNull();
    expect(readState(signState("user_1"))).toEqual({ userId: "user_1", purpose: "gmail" });
  });
});

describe("a Linear issue and the pull request that fixed it", () => {
  beforeEach(resetDb);

  it("become one story, owned by the person who did the work", async () => {
    const dana = await makeUser({ name: "Dana" });
    const github = await makeSource({ provider: "GITHUB", policy: "MANUAL" });
    const linear = await makeSource({ provider: "LINEAR", policy: "MANUAL" });
    const at = new Date(Date.now() - 3 * 3600_000);
    await ingestEvents(github, [
      {
        provider: "GITHUB",
        externalId: "github:acme/relay#pr/88",
        kind: "github.pull_request",
        occurredAt: at,
        title: "PR #88: Resume retries",
        body: "Resume from the last finished step.",
        url: "https://github.com/acme/relay/pull/88",
        actors: [{ provider: "EMAIL", externalId: dana.email }],
        entityRefs: ["github:pr:acme/relay#88"],
        payload: { repo: "acme/relay", number: 88, merged: true },
      },
    ]);
    const lin = issueToEvent(issue({ priority: 1, completedAt: at.toISOString(), assignee: { email: dana.email, name: "Dana" }, creator: null, attachments: { nodes: [{ url: "https://github.com/acme/relay/pull/88" }] } }), "linear.issue_completed");
    await ingestEvents(linear, [lin]);

    const together: string[][] = [];
    const model: StoryModel = {
      name: "spy",
      assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
      clusterEvents: async (evs: ModelEvent[]) => {
        together.push(evs.map((e) => e.provider).sort());
        return { stories: [{ eventIds: evs.map((e) => e.id), rationale: "same fix" }] };
      },
      writeStory: async (req) => ({
        headline: "Retries resume",
        summary: "Retries resume from the last finished step.",
        body: "Details.",
        whyItMatters: "No duplicate emails.",
        whatsNew: "New.",
        claims: [{ statement: "resumes", evidenceIds: req.events.map((e) => e.id) }],
        topics: ["Relay"],
        visual: { type: "none" as const },
        relevance: 0.9,
        grounding: 0.95,
        sensitivity: { level: "LOW" as const, reasons: [] },
      }),
      verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
    };
    await runPipeline({ model, settleMinutes: 0 });

    expect(together).toEqual([["GitHub", "Linear"]]);
    const suggestions = await db.suggestion.findMany({ include: { evidence: true } });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].ownerId).toBe(dana.id);
    expect(suggestions[0].evidence).toHaveLength(2);
  });
});
