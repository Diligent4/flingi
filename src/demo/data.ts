/**
 * Fictional demo workspace: Northbeam, a small startup building "Relay", a
 * workflow automation product. Every person, company and domain here is
 * invented (domains use the reserved .example TLD).
 *
 * These are raw source records. The seed runs them through the real pipeline
 * (noise filter, relevance, consolidation, generation, validation, policy,
 * scheduling), replaying recorded model outputs from ./recordings.ts.
 */
import type { NormalizedEvent } from "@/server/pipeline/types";

export const DEMO_DOMAIN = "northbeam.example";

export const demoUsers = [
  { key: "sam", name: "Sam Adeyemi", title: "Co-founder and CEO", hue: 25, role: "ADMIN" as const, github: null, slack: "U01SAM" },
  { key: "priya", name: "Priya Raman", title: "Engineering Lead", hue: 280, role: "ADMIN" as const, github: "priya-raman", slack: "U01PRIYA" },
  { key: "daniel", name: "Daniel Reyes", title: "Staff Engineer", hue: 210, role: "MEMBER" as const, github: "dreyes", slack: "U01DANIEL" },
  { key: "tom", name: "Tom Lindqvist", title: "Product Manager", hue: 150, role: "MEMBER" as const, github: "tlindqvist", slack: "U01TOM" },
  { key: "maya", name: "Maya Okafor", title: "Account Executive", hue: 50, role: "MEMBER" as const, github: null, slack: "U01MAYA" },
  { key: "hannah", name: "Hannah Cho", title: "Customer Success Lead", hue: 330, role: "MEMBER" as const, github: "hannahcho", slack: "U01HANNAH" },
];
export type DemoUserKey = (typeof demoUsers)[number]["key"];
export const emailOf = (key: DemoUserKey) => `${key}@${DEMO_DOMAIN}`;

export type DemoSourceKey = "relay" | "infra" | "product" | "readaiMaya" | "readaiHannah" | "gmailMaya" | "hubspot";

export const demoSources: Record<
  DemoSourceKey,
  {
    provider: "GITHUB" | "SLACK" | "READAI" | "GMAIL" | "HUBSPOT" | "LINEAR" | "JIRA" | "GCAL";
    connection: string;
    externalId: string;
    name: string;
    url: string | null;
    policy: "IMMEDIATE" | "REVIEW_WINDOW" | "MANUAL";
    visibility: "COMPANY" | "RESTRICTED" | "PRIVATE";
    owner: DemoUserKey | null;
    steward: DemoUserKey | null;
  }
> = {
  relay: { provider: "GITHUB", connection: "github", externalId: "northbeam/relay", name: "northbeam/relay", url: "https://github.com/northbeam/relay", policy: "IMMEDIATE", visibility: "COMPANY", owner: null, steward: "priya" },
  infra: { provider: "GITHUB", connection: "github", externalId: "northbeam/infra", name: "northbeam/infra", url: "https://github.com/northbeam/infra", policy: "MANUAL", visibility: "COMPANY", owner: null, steward: "priya" },
  product: { provider: "SLACK", connection: "slack", externalId: "C01PRODUCT", name: "#product", url: null, policy: "REVIEW_WINDOW", visibility: "COMPANY", owner: null, steward: "tom" },
  readaiMaya: { provider: "READAI", connection: "readai-maya", externalId: "readai:maya", name: "Maya's meetings", url: null, policy: "REVIEW_WINDOW", visibility: "PRIVATE", owner: "maya", steward: null },
  readaiHannah: { provider: "READAI", connection: "readai-hannah", externalId: "readai:hannah", name: "Hannah's meetings", url: null, policy: "REVIEW_WINDOW", visibility: "PRIVATE", owner: "hannah", steward: null },
  gmailMaya: { provider: "GMAIL", connection: "gmail-maya", externalId: "label:Customers", name: "Gmail: Customers label", url: null, policy: "REVIEW_WINDOW", visibility: "PRIVATE", owner: "maya", steward: null },
  hubspot: { provider: "HUBSPOT", connection: "hubspot", externalId: "pipeline:default", name: "HubSpot sales pipeline", url: null, policy: "REVIEW_WINDOW", visibility: "RESTRICTED", owner: null, steward: "sam" },
};

const H = 3600 * 1000;
/** A time `days` days before the anchor, at the given hour (local to the anchor's UTC day). */
export function at(anchor: Date, days: number, hour: number, minute = 0) {
  const d = new Date(anchor.getTime() - days * 24 * H);
  d.setUTCHours(hour, minute, 0, 0);
  return d;
}

const gh = (login: string) => ({ provider: "GITHUB" as const, externalId: login });
const slack = (id: string) => ({ provider: "SLACK" as const, externalId: id });
const email = (address: string) => ({ provider: "EMAIL" as const, externalId: address });

export interface DemoEvent {
  source: DemoSourceKey;
  event: NormalizedEvent;
}

export interface DemoWave {
  /** When this wave is processed by the pipeline. */
  processAt: Date;
  /** When due review windows are checked after processing. */
  publishCheckAt: Date | null;
  events: DemoEvent[];
}

export function demoWaves(now: Date): DemoWave[] {
  const ago = (hours: number) => new Date(now.getTime() - hours * H);

  return [
    // Wave 1, five days ago: a customer onboarding milestone and a product decision.
    {
      processAt: at(now, 5, 15),
      publishCheckAt: at(now, 5, 19),
      events: [
        {
          source: "readaiHannah",
          event: {
            provider: "READAI",
            externalId: "readai:mtg_ridgeway_week1",
            kind: "readai.meeting",
            occurredAt: at(now, 5, 9, 30),
            title: "Ridgeway Freight: week one onboarding check-in",
            url: "https://app.read.ai/analytics/meetings/demo-ridgeway-week1",
            actors: [email(emailOf("hannah")), email("l.moreau@ridgeway-freight.example"), email("k.osei@ridgeway-freight.example")],
            entityRefs: [],
            body: `Summary
Ridgeway has 14 workflows live after the first week, up from the 5 they planned for launch. The biggest win so far is automated proof-of-delivery emails, which replaced a manual process two dispatchers used to spend their mornings on. Lena Moreau (Ridgeway operations) said the dispatch team stopped keeping their parallel spreadsheet on Wednesday.

Topics
- Workflow adoption across the Leeds and Bristol depots
- Proof-of-delivery automation
- Rollout to the remaining depots

Decisions
- Ridgeway will roll out to the remaining three depots once single sign-on is in place.

Action items
- Hannah: share the SSO setup guide with Ridgeway IT.
- Kwame Osei: list the depot managers who need accounts.

Participants: Hannah Cho (Northbeam), Lena Moreau (Ridgeway Freight), Kwame Osei (Ridgeway Freight)`,
          },
        },
        {
          source: "product",
          event: {
            provider: "SLACK",
            externalId: "slack:C01PRODUCT:1700000001.000100",
            kind: "slack.thread",
            occurredAt: at(now, 5, 10, 5),
            title: "#product: Decision on retiring the v1 REST API",
            url: "https://northbeam.slack.com/archives/C01PRODUCT/p1700000001000100",
            actors: [slack("U01TOM"), slack("U01PRIYA"), slack("U01HANNAH")],
            entityRefs: [],
            body: `Tom Lindqvist: Decision: we will retire the v1 REST API on March 31. v2 has had feature parity since October, and v1 traffic is down to 6 workspaces. Migration guide is in the docs under "Moving from v1 to v2". Customer Success will contact the remaining 6 workspaces this week.
Priya Raman: Agreed. Once v1 is gone we can delete the old token middleware and the duplicate rate limiter, which is most of the API on-call noise.
Hannah Cho: We'll send the migration guide to the six workspaces by Friday and offer each of them a 30 minute walkthrough.
Tom Lindqvist: Thanks both. I'll post a reminder here in February.`,
          },
        },
        {
          source: "product",
          event: {
            provider: "SLACK",
            externalId: "slack:C01PRODUCT:1700000002.000200",
            kind: "slack.message",
            occurredAt: at(now, 5, 10, 40),
            title: "#product message",
            url: null,
            actors: [slack("U01DANIEL")],
            entityRefs: [],
            body: "thanks!",
          },
        },
        {
          source: "product",
          event: {
            provider: "SLACK",
            externalId: "slack:C01PRODUCT:1700000003.000300",
            kind: "slack.message",
            occurredAt: at(now, 5, 11, 15),
            title: "#product message",
            url: null,
            actors: [slack("U01TOM")],
            entityRefs: [],
            body: "Can we move tomorrow's roadmap review to 2:30? I'm running late from the customer call.",
          },
        },
      ],
    },

    // Wave 2, four days ago: webhook signing ships; routine changes are filtered out.
    {
      processAt: at(now, 4, 16),
      publishCheckAt: null,
      events: [
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/415",
            kind: "github.pull_request",
            occurredAt: at(now, 4, 11, 20),
            title: "PR #415: Sign outbound webhook requests with HMAC-SHA256",
            url: "https://github.com/northbeam/relay/pull/415",
            actors: [gh("priya-raman"), gh("dreyes")],
            entityRefs: ["github:issue:northbeam/relay#198"],
            payload: { repo: "northbeam/relay", number: 415, author: "priya-raman", merged: true },
            body: `Closes #198.

Customers have asked how to confirm that webhook calls really come from Relay. This adds request signing.

What changes
- Each workspace can generate a webhook signing secret in Settings > Webhooks. It is shown once and can be rotated.
- Every outbound webhook request now carries a \`Relay-Signature: t=<timestamp>,v1=<signature>\` header, computed as HMAC-SHA256 over \`<timestamp>.<raw body>\`.
- The verification guide recommends rejecting requests whose timestamp is more than 5 minutes old, to block replayed requests.
- Webhooks in workspaces without a signing secret keep working unsigned until the workspace generates one.

Files changed
- webhooks/sign.ts (new)
- webhooks/deliver.ts
- web/settings/Webhooks.tsx
- docs/webhooks/verify.md (new)

Review
Daniel Reyes: Should rotation keep the old secret valid for a while?
Priya Raman: Yes, both secrets are accepted for 24 hours after rotation. Added a test for it.`,
          },
        },
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/416",
            kind: "github.pull_request",
            occurredAt: at(now, 4, 12, 5),
            title: "PR #416: Bump postcss from 8.4.31 to 8.4.49",
            url: "https://github.com/northbeam/relay/pull/416",
            actors: [],
            entityRefs: [],
            payload: { repo: "northbeam/relay", number: 416, author: "dependabot[bot]", merged: true },
            body: "Bumps postcss from 8.4.31 to 8.4.49.",
          },
        },
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/417",
            kind: "github.pull_request",
            occurredAt: at(now, 4, 13, 40),
            title: "PR #417: Fix typos in CONTRIBUTING.md",
            url: "https://github.com/northbeam/relay/pull/417",
            actors: [gh("tlindqvist")],
            entityRefs: [],
            payload: { repo: "northbeam/relay", number: 417, author: "tlindqvist", merged: true },
            body: "Fixes a few typos and a broken link in CONTRIBUTING.md.",
          },
        },
      ],
    },

    // Wave 3, three days ago: three pull requests and an issue that together change how retries work.
    {
      processAt: at(now, 3, 17, 30),
      publishCheckAt: null,
      events: [
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#issue/231",
            kind: "github.issue",
            occurredAt: at(now, 9, 14),
            title: "Issue #231: Retrying a failed run repeats steps that already succeeded",
            url: "https://github.com/northbeam/relay/issues/231",
            actors: [gh("hannahcho")],
            entityRefs: ["github:issue:northbeam/relay#231"],
            payload: { repo: "northbeam/relay", number: 231, author: "hannahcho", labels: ["bug", "customer-reported"] },
            body: `Two customers reported duplicate emails after retrying failed runs.

Steps to reproduce: build a workflow with a "Send email" step followed by a step that fails. Retry the run. The email step runs again and the recipient gets a second email.

Expected: retry continues from the step that failed.`,
          },
        },
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/412",
            kind: "github.pull_request",
            occurredAt: at(now, 4, 15, 10),
            title: "PR #412: Persist a checkpoint after each completed step",
            url: "https://github.com/northbeam/relay/pull/412",
            actors: [gh("dreyes"), gh("priya-raman")],
            entityRefs: [],
            payload: { repo: "northbeam/relay", number: 412, author: "dreyes", merged: true },
            body: `Part of #231.

Today a run that fails at step 7 of 9 is retried from step 1, which re-runs steps that already succeeded, including side effects such as sending emails or creating CRM records.

This PR records a checkpoint (run id, step id, step output, completed at) in a new run_checkpoints table after each step completes. There is no behaviour change yet; the resume logic comes in a follow-up.

Files changed
- engine/executor.ts
- engine/checkpoints.ts (new)
- migrations/0087_run_checkpoints.sql (new)

Review
Priya Raman: The checkpoint write needs to happen in the same transaction as the step status update, otherwise we can record a checkpoint for a step we then mark as failed.
Daniel Reyes: Moved it into the same transaction and added a test.`,
          },
        },
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/418",
            kind: "github.pull_request",
            occurredAt: at(now, 3, 10, 20),
            title: "PR #418: Resume failed runs from the last checkpoint",
            url: "https://github.com/northbeam/relay/pull/418",
            actors: [gh("dreyes"), gh("priya-raman"), gh("tlindqvist")],
            entityRefs: [],
            payload: { repo: "northbeam/relay", number: 418, author: "dreyes", merged: true },
            body: `Fixes #231.

When a run is retried, the executor now loads the latest checkpoint for the run, skips steps that already completed and passes their stored outputs to the steps that depend on them. Steps without a checkpoint run as before.

- Added resumeFrom to the retry API.
- The Retry button in the run view now resumes from the last completed step by default. "Retry from start" is still available in the menu.

Tests: integration tests for a failure at the first, a middle and the last step.

Files changed
- engine/executor.ts
- engine/retry.ts
- api/runs.ts
- web/run-view/RetryMenu.tsx
- tests/resume.test.ts (new)

Review
Tom Lindqvist: Copy for the menu: "Retry from last completed step" as the default and "Retry from start" as the secondary option.
Daniel Reyes: Done.`,
          },
        },
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/421",
            kind: "github.pull_request",
            occurredAt: at(now, 3, 15, 0),
            title: "PR #421: Document resume behaviour and idempotency for custom steps",
            url: "https://github.com/northbeam/relay/pull/421",
            actors: [gh("priya-raman"), gh("dreyes")],
            entityRefs: [],
            payload: { repo: "northbeam/relay", number: 421, author: "priya-raman", merged: true },
            body: `Related to #231.

Updates docs/workflows/retries.md:
- Retries now resume from the last completed step.
- Custom steps should be idempotent. A step that fails partway through (after a side effect but before its checkpoint is written) runs again on retry.
- Adds an example of using an idempotency key with the HTTP request step.`,
          },
        },
      ],
    },

    // Wave 4, today: new developments that land in people's digests.
    {
      processAt: now,
      publishCheckAt: null,
      events: [
        {
          source: "readaiMaya",
          event: {
            provider: "READAI",
            externalId: "readai:mtg_kestrel_discovery",
            kind: "readai.meeting",
            occurredAt: ago(26),
            title: "Kestrel Logistics: discovery call",
            url: "https://app.read.ai/analytics/meetings/demo-kestrel-discovery",
            actors: [email(emailOf("maya")), email(emailOf("daniel")), email("j.alvarez@kestrel-logistics.example"), email("r.singh@kestrel-logistics.example")],
            entityRefs: [],
            body: `Summary
Kestrel Logistics onboards new carriers through spreadsheets and email. Each new carrier takes about 3 days to set up, mostly chasing documents and checking insurance certificates by hand. They want to automate document collection and insurance checks.

Decisions
- Kestrel proposed a 30-day pilot on carrier onboarding starting December 1, with their carrier operations team (4 people).

Concerns
- Their IT team needs an audit log of every automated decision before production data is connected.

Action items
- Maya: send a written pilot plan.
- Daniel: prototype the insurance certificate check using a sample certificate from Kestrel.

Participants: Maya Okafor (Northbeam), Daniel Reyes (Northbeam), Jordan Alvarez (Kestrel Logistics), Ravi Singh (Kestrel Logistics)`,
          },
        },
        {
          source: "gmailMaya",
          event: {
            provider: "GMAIL",
            externalId: "gmail:thread_kestrel_pilot_plan",
            kind: "gmail.thread",
            occurredAt: ago(2),
            title: "Re: Northbeam x Kestrel pilot plan",
            url: "https://mail.google.com/mail/u/0/#inbox/demo-kestrel-pilot",
            actors: [email("j.alvarez@kestrel-logistics.example"), email(emailOf("maya"))],
            entityRefs: [],
            body: `From: Jordan Alvarez <j.alvarez@kestrel-logistics.example>
To: Maya Okafor <maya@northbeam.example>

Hi Maya,

Thanks for the pilot plan. We reviewed it internally and we're good to go for December 1. Our IT team will need the audit log export described in section 3 before we connect production data.

Best,
Jordan`,
          },
        },
        {
          source: "hubspot",
          event: {
            provider: "HUBSPOT",
            externalId: "hubspot:deal/90017:stage/pilot_agreed",
            kind: "hubspot.deal_stage",
            occurredAt: ago(1.5),
            title: "Deal stage changed: Kestrel Logistics, carrier onboarding",
            url: "https://app.hubspot.com/contacts/demo/deal/90017",
            actors: [email(emailOf("maya"))],
            owner: email(emailOf("maya")),
            entityRefs: ["customer:domain:kestrel-logistics.example", "hubspot:deal:90017"],
            body: `Deal: Kestrel Logistics, carrier onboarding
Stage: Discovery -> Pilot agreed
Owner: Maya Okafor
Company domain: kestrel-logistics.example
Next step: pilot kickoff on December 1`,
          },
        },
        {
          source: "readaiHannah",
          event: {
            provider: "READAI",
            externalId: "readai:mtg_brightwater_renewal",
            kind: "readai.meeting",
            occurredAt: ago(20),
            title: "Brightwater Health: renewal check-in",
            url: "https://app.read.ai/analytics/meetings/demo-brightwater-renewal",
            actors: [email(emailOf("hannah")), email("a.nwosu@brightwater-health.example")],
            entityRefs: [],
            body: `Summary
Brightwater is unhappy about the November 4 outage, which delayed their patient intake workflows for 6 hours. They asked for a 15% discount on renewal as a goodwill gesture and want a written incident report. Hannah agreed to send the report by Friday; the discount request will be discussed with Sam. On the positive side, their intake team now processes referrals on the same day they arrive.

Action items
- Hannah: send the written incident report by Friday.
- Hannah: discuss the discount request with Sam before the renewal call.

Participants: Hannah Cho (Northbeam), Ada Nwosu (Brightwater Health)`,
          },
        },
        {
          source: "relay",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/relay#pr/426",
            kind: "github.pull_request",
            occurredAt: ago(1),
            title: "PR #426: Show how long each step took in run history",
            url: "https://github.com/northbeam/relay/pull/426",
            actors: [gh("dreyes"), gh("tlindqvist")],
            entityRefs: [],
            payload: { repo: "northbeam/relay", number: 426, author: "dreyes", merged: true },
            body: `Run history only showed the total duration of a run, so finding the slow step meant opening each step's log.

This adds a duration column to the step list in the run view and highlights the slowest step of each run. Durations come from the existing step started/completed timestamps; no new data is collected.

Files changed
- web/run-view/StepList.tsx
- web/run-view/formatDuration.ts (new)
- api/runs.ts

Review
Tom Lindqvist: Support asked for exactly this last month. Looks good.`,
          },
        },
        {
          source: "infra",
          event: {
            provider: "GITHUB",
            externalId: "github:northbeam/infra#pr/77",
            kind: "github.pull_request",
            occurredAt: ago(22),
            title: "PR #77: Move the background job queue from Redis to Postgres",
            url: "https://github.com/northbeam/infra/pull/77",
            actors: [gh("priya-raman"), gh("dreyes")],
            entityRefs: [],
            payload: { repo: "northbeam/infra", number: 77, author: "priya-raman", merged: true },
            body: `We're removing Redis from the stack.

Background jobs are now stored in a jobs table in the main Postgres database, and workers claim them with SELECT ... FOR UPDATE SKIP LOCKED. The API enqueues jobs in the same transaction as the change that triggers them, so a job can no longer be lost when the API writes data but fails to reach Redis.

Measured on staging: p95 enqueue latency went from 4ms to 6ms.

Rollout: the Redis cluster stays up, unused, for one week of monitoring and is then decommissioned.

Files changed
- services/queue/postgres.ts (new)
- services/queue/redis.ts (deleted)
- terraform/redis.tf
- migrations/0091_jobs.sql (new)`,
          },
        },
        {
          source: "product",
          event: {
            provider: "SLACK",
            externalId: "slack:C01PRODUCT:1700000009.000900",
            kind: "slack.thread",
            occurredAt: ago(3),
            title: "#product: Guided setup checklist for new workspaces",
            url: "https://northbeam.slack.com/archives/C01PRODUCT/p1700000009000900",
            actors: [slack("U01TOM"), slack("U01HANNAH"), slack("U01SAM")],
            entityRefs: [],
            body: `Tom Lindqvist: Decision from today's onboarding review: starting next sprint, every new workspace gets a guided setup checklist with three steps: connect a data source, build a first workflow, invite a teammate. In the last month 41% of new workspaces never built a workflow, and most of them never connected a data source.
Hannah Cho: We'll track checklist completion weekly for the first two weeks and share it here.
Sam Adeyemi: Good call. Let's look at the numbers together after the first two weeks.`,
          },
        },
        {
          source: "product",
          event: {
            provider: "SLACK",
            externalId: "slack:C01PRODUCT:1700000010.001000",
            kind: "slack.message",
            occurredAt: ago(2.5),
            title: "#product message",
            url: null,
            actors: [slack("U01MAYA")],
            entityRefs: [],
            body: "sounds good",
          },
        },
      ],
    },
  ];
}

/** Comments and reactions people left on posts, keyed by a source event external id in the post. */
export const demoConversation: Array<{
  eventExternalId: string;
  comments: Array<{ by: DemoUserKey; body: string; hoursAfter: number }>;
  reactions: Array<{ by: DemoUserKey; emoji: "thumbs" | "heart" | "celebrate" | "insight" | "eyes" | "thanks" }>;
}> = [
  {
    eventExternalId: "github:northbeam/relay#pr/418",
    comments: [
      { by: "hannah", body: "Thank you. I'll let the two customers who reported duplicate emails know it's fixed.", hoursAfter: 1 },
      { by: "tom", body: "Does the retry menu make the difference between resuming and starting over clear?", hoursAfter: 2 },
      { by: "daniel", body: "\"Retry from last completed step\" is the default, and \"Retry from start\" is the second option in the menu.", hoursAfter: 2.5 },
    ],
    reactions: [
      { by: "hannah", emoji: "celebrate" },
      { by: "sam", emoji: "celebrate" },
      { by: "maya", emoji: "thumbs" },
      { by: "tom", emoji: "insight" },
    ],
  },
  {
    eventExternalId: "github:northbeam/relay#pr/415",
    comments: [{ by: "maya", body: "A prospect's IT team asked about this last week. Sending them the verification guide.", hoursAfter: 3 }],
    reactions: [
      { by: "maya", emoji: "thanks" },
      { by: "sam", emoji: "thumbs" },
    ],
  },
  {
    eventExternalId: "slack:C01PRODUCT:1700000001.000100",
    comments: [{ by: "daniel", body: "Looking forward to deleting that middleware.", hoursAfter: 4 }],
    reactions: [
      { by: "priya", emoji: "thumbs" },
      { by: "daniel", emoji: "heart" },
    ],
  },
  {
    eventExternalId: "readai:mtg_ridgeway_week1",
    comments: [
      { by: "sam", body: "Great first week. Let's make sure SSO comes up in the next roadmap review.", hoursAfter: 1.5 },
      { by: "tom", body: "Added it to the agenda.", hoursAfter: 3 },
    ],
    reactions: [
      { by: "sam", emoji: "celebrate" },
      { by: "maya", emoji: "heart" },
      { by: "priya", emoji: "thumbs" },
      { by: "daniel", emoji: "celebrate" },
    ],
  },
];
