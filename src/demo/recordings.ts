/**
 * Recorded model outputs for the demo workspace (see ./data.ts).
 *
 * These were written to match what the live pipeline should produce, and are
 * replayed by RecordedStoryModel. They pass through the same validation as
 * live output: evidence ids, visual grounding (metric quotes must appear in
 * the records), emoji stripping, sensitive-content rules and policy.
 */
import type { Recordings } from "@/server/ai/recorded";
import { storyKey } from "@/server/ai/recorded";

const RETRY = [
  "github:northbeam/relay#issue/231",
  "github:northbeam/relay#pr/412",
  "github:northbeam/relay#pr/418",
  "github:northbeam/relay#pr/421",
];
const WEBHOOK = ["github:northbeam/relay#pr/415"];
const V1 = ["slack:C01PRODUCT:1700000001.000100"];
const RIDGEWAY = ["readai:mtg_ridgeway_week1"];
const KESTREL = ["readai:mtg_kestrel_discovery", "gmail:thread_kestrel_pilot_plan", "hubspot:deal/90017:stage/pilot_agreed"];
const BRIGHTWATER = ["readai:mtg_brightwater_renewal"];
const STEP_TIMING = ["github:northbeam/relay#pr/426"];
const QUEUE = ["github:northbeam/infra#pr/77"];
const CHECKLIST = ["slack:C01PRODUCT:1700000009.000900"];

export const demoRecordings: Recordings = {
  relevance: {
    "readai:mtg_ridgeway_week1": { score: 0.82, reason: "Customer adoption milestone with a concrete outcome." },
    "slack:C01PRODUCT:1700000001.000100": { score: 0.86, reason: "Product decision with a date that affects customers and engineering." },
    "github:northbeam/relay#pr/415": { score: 0.8, reason: "New security capability customers asked for." },
    "github:northbeam/relay#pr/417": { score: 0.12, reason: "Documentation typo fix." },
    "github:northbeam/relay#issue/231": { score: 0.7, reason: "Customer-reported bug, context for the retry work." },
    "github:northbeam/relay#pr/412": { score: 0.62, reason: "Groundwork for resuming failed runs; no behaviour change alone." },
    "github:northbeam/relay#pr/418": { score: 0.9, reason: "Changes how retries behave for every customer." },
    "github:northbeam/relay#pr/421": { score: 0.55, reason: "Documents the new retry behaviour." },
    "readai:mtg_kestrel_discovery": { score: 0.84, reason: "New customer pilot taking shape." },
    "gmail:thread_kestrel_pilot_plan": { score: 0.8, reason: "Customer confirmed the pilot." },
    "hubspot:deal/90017:stage/pilot_agreed": { score: 0.72, reason: "Deal moved to pilot." },
    "readai:mtg_brightwater_renewal": { score: 0.78, reason: "Renewal risk and follow-up actions for a customer." },
    "github:northbeam/relay#pr/426": { score: 0.68, reason: "Visible improvement to run history requested by support." },
    "github:northbeam/infra#pr/77": { score: 0.76, reason: "Infrastructure simplification with a reliability effect." },
    "slack:C01PRODUCT:1700000009.000900": { score: 0.83, reason: "Product decision about onboarding, backed by a metric." },
  },

  clusters: [RETRY, KESTREL],

  stories: {
    [storyKey(RIDGEWAY)]: {
      headline: 'Ridgeway is running 14 workflows after week one',
      summary: 'Well past the 5 they planned, and two dispatchers got their mornings back.',
      body: '- Proof-of-delivery emails are now automatic\n- Dispatch dropped its backup spreadsheet on Wednesday\n- Next three depots wait on single sign-on',
      whyItMatters: 'SSO is now the only thing blocking a wider rollout.',
      whatsNew: "First adoption numbers from Ridgeway since go-live.",
      claims: [
        { statement: "14 workflows live after the first week, up from 5 planned", evidenceIds: RIDGEWAY },
        { statement: "Proof-of-delivery emails replaced a manual process two dispatchers spent mornings on", evidenceIds: RIDGEWAY },
        { statement: "Dispatch stopped keeping the parallel spreadsheet on Wednesday", evidenceIds: RIDGEWAY },
        { statement: "Rollout to remaining three depots waits on single sign-on", evidenceIds: RIDGEWAY },
      ],
      topics: ["Ridgeway Freight", "Onboarding", "Single sign-on"],
      visual: {
        type: "metric",
                metrics: [
          {
            label: "Workflows live, vs 5 planned",
            before: "5",
            after: "14",
            quote: "Ridgeway has 14 workflows live after the first week, up from the 5 they planned for launch",
          },
        ],
      },
      relevance: 0.82,
      grounding: 0.95,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(V1)]: {
      headline: 'The v1 API retires March 31',
      summary: 'Only 6 workspaces still use it, and Customer Success is reaching out this week.',
      body: '- v2 has matched v1 since October\n- Migration guide: "Moving from v1 to v2" in the docs\n- Each workspace gets a 30-minute walkthrough offer\n- Engineering can delete the code behind most API on-call alerts',
      whyItMatters: 'Know a v1 workspace? They need to move by March 31.',
      whatsNew: "A firm retirement date; previously v1 was deprecated without one.",
      claims: [
        { statement: "v1 REST API retired on March 31", evidenceIds: V1 },
        { statement: "6 workspaces still use v1", evidenceIds: V1 },
        { statement: "v2 has had parity since October", evidenceIds: V1 },
        { statement: "CS will send the guide by Friday and offer walkthroughs", evidenceIds: V1 },
        { statement: "Old token middleware and duplicate rate limiter can be deleted; most API on-call noise", evidenceIds: V1 },
      ],
      topics: ["Public API", "Deprecation"],
      visual: {
        type: "timeline",
        events: [
          { date: "October", label: "v2 matches v1" },
          { date: "This week", label: "CS contacts 6 workspaces" },
          { date: "February", label: "Reminder in #product" },
          { date: "March 31", label: "v1 switched off" },
        ],
      },
      relevance: 0.86,
      grounding: 0.94,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(WEBHOOK)]: {
      headline: "Customers can now verify Relay's webhooks",
      summary: 'Every webhook can carry a signature, so receiving systems know it really came from Relay.',
      body: '- Generate a signing secret in Settings > Webhooks\n- Requests carry a Relay-Signature header (HMAC-SHA256)\n- Guide recommends rejecting requests older than 5 minutes\n- Old and new secrets both work for 24 hours after rotation\n- Opt-in: unsigned webhooks keep working',
      whyItMatters: 'A ready answer for customer security reviews.',
      whatsNew: "Webhooks were previously unsigned.",
      claims: [
        { statement: "Workspaces can generate a signing secret in Settings > Webhooks", evidenceIds: WEBHOOK },
        { statement: "Requests include Relay-Signature, HMAC-SHA256 over timestamp and body", evidenceIds: WEBHOOK },
        { statement: "Guide recommends rejecting requests older than 5 minutes", evidenceIds: WEBHOOK },
        { statement: "Both secrets accepted for 24 hours after rotation", evidenceIds: WEBHOOK },
        { statement: "Workspaces without a secret keep receiving unsigned webhooks", evidenceIds: WEBHOOK },
        { statement: "Customers asked how to confirm webhook calls come from Relay", evidenceIds: WEBHOOK },
      ],
      topics: ["Webhooks", "Security"],
      visual: {"type": "flow", "title": "How a signed webhook is checked", "steps": [{"label": "Relay signs", "isNew": true}, {"label": "Header attached", "isNew": true}, {"label": "Customer verifies", "isNew": true}, {"label": "Workflow continues"}]},
      relevance: 0.8,
      grounding: 0.93,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(RETRY)]: {
      headline: 'Retries now pick up where they stopped',
      summary: "A failed run no longer starts over, so finished steps like emails don't happen twice.",
      body: '- Fixes issue #231: duplicate emails after a retry\n- PR #412 saves a checkpoint after each step\n- PR #418 resumes from the last checkpoint; "Retry from start" is still in the menu\n- PR #421 docs: custom steps should be safe to run twice',
      whyItMatters: 'Customers stop seeing duplicate emails after retrying.',
      whatsNew: "Retries previously always restarted from step 1.",
      claims: [
        { statement: "Retries previously started from step 1 and repeated completed steps", evidenceIds: ["github:northbeam/relay#pr/412", "github:northbeam/relay#issue/231"] },
        { statement: "Two customers reported duplicate emails", evidenceIds: ["github:northbeam/relay#issue/231"] },
        { statement: "Checkpoint recorded after each step in the same transaction", evidenceIds: ["github:northbeam/relay#pr/412"] },
        { statement: "Executor loads latest checkpoint, skips completed steps, passes stored outputs", evidenceIds: ["github:northbeam/relay#pr/418"] },
        { statement: "Retry button defaults to last completed step; Retry from start in menu", evidenceIds: ["github:northbeam/relay#pr/418"] },
        { statement: "Steps failing partway run again; docs recommend idempotent custom steps", evidenceIds: ["github:northbeam/relay#pr/421"] },
      ],
      topics: ["Workflow engine", "Reliability"],
      visual: {"type": "before_after", "before": {"label": "Before", "points": ["Retry restarts at step 1", "Emails can send twice"]}, "after": {"label": "Now", "points": ["Resumes after last finished step", "Earlier results reused"]}},
      relevance: 0.9,
      grounding: 0.95,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(KESTREL)]: {
      headline: 'Kestrel Logistics starts a 30-day pilot Dec 1',
      summary: 'They want to automate carrier onboarding, which takes them about 3 days per carrier today.',
      body: "- Pilot team: Kestrel's 4-person carrier operations team\n- Scope: document collection and insurance certificate checks\n- Daniel is prototyping the insurance check\n- Kestrel's IT needs an audit log export before production data\n- HubSpot: Discovery to Pilot agreed",
      whyItMatters: 'Audit log export is needed before Dec 1 go-live.',
      whatsNew: "Kestrel moved from discovery to an agreed pilot.",
      claims: [
        { statement: "Kestrel confirmed a pilot starting December 1", evidenceIds: ["gmail:thread_kestrel_pilot_plan", "hubspot:deal/90017:stage/pilot_agreed"] },
        { statement: "30-day pilot on carrier onboarding with a team of 4", evidenceIds: ["readai:mtg_kestrel_discovery"] },
        { statement: "About 3 days per carrier, spreadsheets and email", evidenceIds: ["readai:mtg_kestrel_discovery"] },
        { statement: "Daniel prototyping insurance certificate check", evidenceIds: ["readai:mtg_kestrel_discovery"] },
        { statement: "IT needs audit log export before production data", evidenceIds: ["gmail:thread_kestrel_pilot_plan", "readai:mtg_kestrel_discovery"] },
        { statement: "Deal moved to Pilot agreed", evidenceIds: ["hubspot:deal/90017:stage/pilot_agreed"] },
      ],
      topics: ["Kestrel Logistics", "Carrier onboarding", "Audit log"],
      visual: {"type": "before_after", "before": {"label": "Today", "points": ["Spreadsheets and email", "About 3 days per carrier"]}, "after": {"label": "Pilot tests", "points": ["Automated document collection", "Automated insurance checks"]}},
      relevance: 0.86,
      grounding: 0.92,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(BRIGHTWATER)]: {
      headline: 'Brightwater renewal: outage follow-up',
      summary: 'Brightwater wants a written report on the November 4 outage; Hannah sends it Friday.',
      body: '- The outage delayed their intake workflows for 6 hours\n- A commercial request goes to Sam before the renewal call\n- Good news: referrals are now processed same-day',
      whyItMatters: 'A renewal is at stake.',
      whatsNew: "First direct feedback from Brightwater on the November 4 outage.",
      claims: [
        { statement: "November 4 outage delayed intake workflows for 6 hours", evidenceIds: BRIGHTWATER },
        { statement: "Hannah will send an incident report by Friday", evidenceIds: BRIGHTWATER },
        { statement: "Commercial request to be discussed with Sam", evidenceIds: BRIGHTWATER },
        { statement: "Referrals processed same day", evidenceIds: BRIGHTWATER },
      ],
      topics: ["Brightwater Health", "Renewal", "Incident follow-up"],
      visual: { type: "none" },
      relevance: 0.74,
      grounding: 0.9,
      sensitivity: {
        level: "HIGH",
        reasons: ["Renewal negotiation and a pricing request from the customer", "Customer dissatisfaction that the customer may expect to stay private"],
      },
    },

    [storyKey(STEP_TIMING)]: {
      headline: 'Run history now shows time per step',
      summary: 'Spotting the slow step in a workflow no longer means digging through logs.',
      body: '- New duration column in the run view\n- The slowest step is highlighted\n- Uses timestamps Relay already records\n- Support asked for this last month',
      whyItMatters: 'Faster answers to "why is my workflow slow?"',
      whatsNew: "Per-step timing was previously only visible in individual step logs.",
      claims: [
        { statement: "Run history only showed total duration; finding slow step meant opening logs", evidenceIds: STEP_TIMING },
        { statement: "Duration column and slowest step highlighted", evidenceIds: STEP_TIMING },
        { statement: "Uses existing timestamps, no new data", evidenceIds: STEP_TIMING },
        { statement: "Support asked for this last month", evidenceIds: STEP_TIMING },
      ],
      topics: ["Run history", "Support"],
      visual: { type: "none" },
      relevance: 0.68,
      grounding: 0.96,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(QUEUE)]: {
      headline: 'Background jobs moved from Redis to Postgres',
      summary: 'One less system to run, and jobs can no longer get lost between the two.',
      body: '- Jobs live in a Postgres table, claimed with SKIP LOCKED\n- Enqueued in the same transaction as the change that triggers them\n- Staging p95 enqueue latency: 4ms to 6ms\n- Redis is decommissioned after a week of monitoring',
      whyItMatters: 'Simpler stack, one failure mode gone.',
      whatsNew: "Jobs previously went through a separate Redis cluster.",
      claims: [
        { statement: "Jobs stored in Postgres jobs table, claimed with SKIP LOCKED", evidenceIds: QUEUE },
        { statement: "Enqueued in the same transaction, job can't be lost", evidenceIds: QUEUE },
        { statement: "p95 enqueue latency 4ms to 6ms on staging", evidenceIds: QUEUE },
        { statement: "Redis kept for a week then decommissioned", evidenceIds: QUEUE },
      ],
      topics: ["Infrastructure", "Background jobs"],
      visual: {"type": "system", "title": "Where background jobs live now", "nodes": [{"id": "api", "label": "API"}, {"id": "pg", "label": "Postgres"}, {"id": "workers", "label": "Workers"}], "edges": [{"from": "api", "to": "pg", "label": "enqueue", "isNew": true}, {"from": "pg", "to": "workers", "label": "claim", "isNew": true}]},
      relevance: 0.76,
      grounding: 0.94,
      sensitivity: { level: "LOW", reasons: [] },
    },

    [storyKey(CHECKLIST)]: {
      headline: 'New workspaces get a setup checklist',
      summary: '41% of new workspaces never built a workflow last month; a 3-step checklist ships next sprint.',
      body: '- Steps: connect a data source, build a workflow, invite a teammate\n- Most stuck workspaces never connected a data source\n- CS tracks completion weekly for two weeks',
      whyItMatters: 'Targets the biggest gap in onboarding.',
      whatsNew: "New workspaces previously started with an empty canvas.",
      claims: [
        { statement: "Three-step checklist for every new workspace starting next sprint", evidenceIds: CHECKLIST },
        { statement: "41% of new workspaces never built a workflow last month", evidenceIds: CHECKLIST },
        { statement: "Most never connected a data source", evidenceIds: CHECKLIST },
        { statement: "CS tracks completion weekly for two weeks; Sam reviews after", evidenceIds: CHECKLIST },
      ],
      topics: ["Onboarding", "Activation"],
      visual: {
        type: "metric",
        metrics: [
          {
            label: "Never built a workflow",
            value: "41%",
            quote: "In the last month 41% of new workspaces never built a workflow",
          },
        ],
      },
      relevance: 0.83,
      grounding: 0.95,
      sensitivity: { level: "LOW", reasons: [] },
    },
  },
};
