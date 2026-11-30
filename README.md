# Flingi

An internal team feed that writes itself. Flingi reads activity from GitHub, Slack, Read.ai, Gmail, Google Calendar, HubSpot, Linear and Jira, works out which developments are worth sharing, consolidates related records into one story, and writes a short post that a non-engineer can understand in about ten seconds. Posts about someone's own work wait in their private digest, where they can share, edit or keep them private before anything is published.

There are two screens: **Team Feed** and **My Digest**.

Reactions take any emoji: the row shows six, ordered by what each person reacts with most (and most recently), and the **+** opens a full picker with search and skin tones. Replies take reactions too, kept small: tiny pills after the reply's time (three at most, then "+n"), and a smiley that appears on hover, or holding the reply on a touch screen, opens the same quick row. A mouse keeps its right-click menu. The reply's author hears about them in the bell, grouped per reply. Each post shows how many people have seen it (not counting its author), as a number only; who saw it is never shown.

**Feed order.** The home feed shows what's new to you first, then what you've read in the last three days, then older posts by date. The first two parts are ranked by how much each post is being picked up, weighed against its age: heat is reactions + 2 × replies + ¼ × views, and the score is (heat + 3) / (hours since its last news + 2)^1.8, where "last news" is publication or, for a post that's back because of new replies, the latest reply. The +3 head start means a new post with no reactions still ranks well, and anything published in the last six hours always comes before older posts, so new posts are never buried. The weights are in `src/lib/ranking.ts`.

**Notifications.** The bell in the header lists what other people did on your posts (reactions, grouped per post, and replies) and any comment that @mentions you, newest first, going back 30 days. "Your posts" are the ones you wrote or are credited on, since a story Flingi writes about your work names you as a contributor. The bell's count is what's new since you last opened it; opening it marks those read. Each row opens the post, and a reply or mention scrolls to that comment and highlights it.

**@mentions.** Typing `@` in a comment suggests people by handle or name. A handle is the part of someone's email before the @ (`dana.levi@acme.com` is `@dana.levi`); if two people in a workspace share one, whoever joined first keeps it and the others get a number (`@dana2`). Handles are worked out from the workspace's people, not stored, so a clash can never get in the way of signing in. Mentions are resolved when a comment is saved or edited (an edit notifies only people newly mentioned) and only match people in the same workspace.

**@mentions in posts.** Posts can mention people too, and show them by name ("@dana.levi" reads as "Dana Levi"). The writer sees each colleague in the records as "Name (@handle)" and is asked to use the handle when it names them; afterwards, any handle of someone in the workspace who isn't in the story's records becomes their plain name (anything else that looks like a handle, say "@vercel/queue", is left as written and matches nobody), so a generated post can only notify people its records name. Story rules that name a person ("never mention Dana Levi") also catch their handle. Whether live Claude actually writes handles as asked has **not been run yet**; tests use a stand-in model. Visuals never carry mentions. People can also @mention anyone while writing a post or editing a draft in their digest. When a post is published, everyone it mentions (other than its author) gets a notification.

**Credit.** An opened post lists who worked on it. Anyone can add someone it missed ("Someone missing?"); the post's author confirms, or for a post Flingi wrote on its own, its reviewer (whoever owned the draft) or an administrator. Administrators are asked about posts that have neither an author nor a reviewer. People who confirm credit on a post credit others directly. Confirming adds the person as a contributor, so the post is theirs from then on: it shows under their name and its reactions and replies reach their notifications. The person who confirms is told about each suggestion, and the person credited is told when it's confirmed. A suggestion the author turned down can't be made again by someone else.

Administrators can hide a post from the feed from its **⋯** menu; hidden posts are kept (with their comments and reactions) and listed under "hidden posts" above the feed, where they can be shown again. A post's owner (its author, or for a post Flingi wrote on its own, its reviewer) can **Unshare** it from the same menu: it leaves the feed for everyone, its comments and reactions are kept, and it stays listed as "Unshared" in their digest, where they can open it and **Share again**. An owner can only bring back a post they took down themselves; one an administrator hid stays down until an administrator brings it back. Something kept private can be shared after all, for a week: in the digest's Recently list, clicking a **Private** row opens the card again to edit and **Share now**. Keeping a story private lets teammates on the same email or Slack thread get their own, so before sharing, the card warns when a teammate's story already covers that thread. Settings, connections and a small "Write a post" action sit behind the header icons.

**My Digest on a phone.** Swipe a suggestion right to share it or left to keep it private. For five seconds the card shows "Sharing" or "Keeping private" with an **Undo**; nothing reaches the server until that time is up. Leaving the page or switching apps during those seconds sends it straight away, so a swipe is never lost.

**Writing a post.** Sources and dates in the request are filters, not search words: "go over my Read.ai calls from today" looks only at today's Read.ai records (the day is the team's, `FLINGI_TIMEZONE`, default Asia/Jerusalem), and "meetings" or "calls" with no source named means Read.ai or Calendar. Within those filters the other words only rank; with no filters they have to match. When the filters leave nothing, the composer says so ("no Read.ai records from today") instead of drafting from something unrelated, and the writer is told to score a draft as irrelevant rather than write about records that don't match the request. The parsing is in `src/lib/compose-request.ts`. "Draft it" first shows the records Flingi found, then "Writing the draft" with a running timer and a **Stop** button. Drafting runs in a route handler (`/api/compose/draft`) that streams both steps, not a server action, because a tab runs server actions one at a time and a slow draft would hold up every reaction and share. The dialog can be closed while it works: the **Write** button spins while drafting and shows a dot when a draft is waiting. The idea and the draft, including hand edits, are kept in this browser (per person) until the post is shared. A draft cut off by a reload isn't restarted on its own, since each run is billed; the idea comes back with a **Try again** button.

## Status at a glance

| Area | State |
| --- | --- |
| Team Feed, My Digest, expanded posts, comments, reactions, settings | Built and checked in the browser (desktop and mobile widths) against demo data |
| Notifications, @mentions, credit, reply reactions, view counts, feed order | Built, covered by tests against a real Postgres database, and checked in the browser against demo data. The writer's use of @handles is **not verified with live Claude** |
| Database, migrations, publishing scheduler, authorization | Built; covered by tests against a real Postgres database |
| Source-to-story pipeline (relevance, consolidation, generation, fact-check, validation, policy) | Built; runs end to end in demo mode with recorded model outputs and in tests |
| Live Claude calls (`ANTHROPIC_API_KEY`) | **Verified**: the demo and two weeks of real Slack activity ran end to end on Claude Opus 5.5 |
| Batch writing for scheduled runs | Built and covered by tests. **Request shape verified** against the live Batches API on Haiku 5.5 (a draft and a fact-check, both parsed; the batch took about 5 minutes). Not yet run in a scheduled update |
| Slack | **Verified** with a real Slack workspace: people provisioned from the directory, public channels discovered, threads read |
| Google Workspace SSO | Implemented, **not tested** (no OAuth client configured) |
| GitHub, HubSpot | Credentials verified read-only; no sources configured yet, so not run end to end |
| Read.ai, Gmail | Implemented, **not verified** (Gmail needs a person to connect; Read.ai needs a deployed URL) |
| Linear, Jira, Google Calendar | Implemented with unit tests on the selection rules; **not run against the real APIs** (no keys yet) |
| Vercel deployment | **Live** at https://flingi.app (Pro plan, Frankfurt region, Neon Postgres in Frankfurt). Scheduled runs Sunday to Thursday |

Nothing in the "not verified" rows should be assumed to work until it has been run with real credentials.

## Running locally

Requirements: Node 22, pnpm 9, PostgreSQL 15+.

```bash
pnpm install
cp .env.example .env        # then fill in DATABASE_URL, TEST_DATABASE_URL, AUTH_SECRET, TOKEN_ENCRYPTION_KEY
pnpm prisma migrate deploy
DEMO_MODE=true pnpm db:seed # builds the fictional demo workspace
pnpm dev
```

With `DEMO_MODE=true` the sign-in page lists the demo people; pick one to explore. Without Google credentials, demo sign-in is the only way in.

Useful commands:

| Command | What it does |
| --- | --- |
| `pnpm test` | Unit and database tests. Uses `TEST_DATABASE_URL` only, and refuses to run if it equals `DATABASE_URL`. The test database is truncated between tests. |
| `pnpm lint` | ESLint, including the `pulse/no-decorative-emoji` rule |
| `pnpm typecheck` | TypeScript |
| `pnpm build` | Prisma client generation and production build |
| `pnpm db:seed` | Rebuilds demo data (only rows marked `isDemo`; never touches live data). `--live` runs the demo through real Claude instead of recordings |
| `pnpm flingi:run` | One scheduled pass: people, sources, sync, stories, publishing. `--every 2h` keeps running |

## Demo workspace

The seed creates **Northbeam**, a fictional startup building a workflow product called Relay. All people, companies and domains are invented (`.example` domains). Demo posts carry a "Demo" tag and a banner explains it.

The seed does not insert finished posts. It ingests raw source records (pull requests, Slack threads, meeting notes, an email thread, a CRM stage change) in four waves at different points in time and runs each wave through the real pipeline, replaying recorded model outputs from `src/demo/recordings.ts`. Those recordings were hand-written to match what the live pipeline should produce, and they go through the same validation, sensitivity rules and publishing policy as live output. What you get:

- Three pull requests and an issue consolidated into one post about resumable retries, with a before-and-after visual.
- A webhook-signing change, a v1 API retirement decision (timeline), a customer onboarding milestone (metric), a run-history improvement (text only).
- A dependency bump, a typo fix and Slack chatter that were filtered out as noise.
- **Maya**: a customer meeting, follow-up email and CRM update consolidated into one scheduled suggestion with a countdown.
- **Hannah**: a renewal meeting flagged as sensitive (commercial terms), waiting for approval.
- **Priya**: an infrastructure change from a repository that requires approval, waiting for her as the repository's steward.
- **Tom**: a product decision from Slack, scheduled.
- Comments and reactions on older posts.

## How Flingi runs

Flingi works on a schedule, not in real time. Each run (`pnpm flingi:run` locally, `/api/cron/sync` on Vercel) does the following:

1. **People.** Everyone in the Slack workspace with a company email (`ALLOWED_EMAIL_DOMAINS`) gets a Flingi account, so their messages and CRM deals land in their own digest before they ever sign in. Guests and bots are skipped. People listed in `ADMIN_EMAILS` become administrators. Nobody is shared about automatically until they've signed in once.
2. **Sources.** Every public Slack channel becomes a source automatically. With the `channels:join` scope the bot joins channels it isn't in yet. New channels start at `SLACK_CHANNEL_POLICY` (manual approval by default). Private channels and DMs are never read. GitHub repositories and HubSpot pipelines are added by an administrator in Settings.
3. **Sync.** New activity since the last run. Slack re-reads a rolling window (`SLACK_WINDOW_HOURS`, default 72) so replies to recent threads are caught.
4. **Stories.** Relevance, consolidation, writing, fact-check, validation and policy, within a time budget so a cron invocation always finishes. Anything left over waits for the next run.

   **Batch writing.** A scheduled run sends its stories' drafts and fact-checks to the Claude Message Batches API, which charges half for every token, instead of writing them on the spot (`src/server/pipeline/batch.ts`). Later runs and the publish cron (every 15 minutes in the workday) collect what's back: a draft goes on to its fact-check in the next batch, and a checked draft is decided and stored exactly like one written directly. When the publish cron finishes stories, their owners get their digest ping then rather than at the next update. So a story usually lands 30 to 60 minutes after the run that found it, instead of during it. Batches can take up to 24 hours, and nothing is collected outside the cron hours, so a story found late on Thursday can wait for Sunday. A rewrite after a failed fact-check, and any step a batch couldn't do (an error, a refusal, an expired batch), runs directly at full price. If a batch can't be sent at all, the run writes its stories directly. While a story is out, its records are marked `WRITING` and later runs leave them alone, even if a sync finds one changed (the story is fact-checked against the new content when it's finished, as a written story keeps its records); mail already out in someone else's story waits for it, so a thread in two mailboxes is still written once. The story is decided on the sources, rules and coverage at the time it's finished. An update started with "Update now", `pnpm db:seed --live` and drafting a post in the composer always write directly, since someone is waiting. `pnpm flingi:run` batches like the cron; with `--every` each pass collects what the last one sent. `FLINGI_BATCH=false` turns batching off; stories already sent are still collected. Batch results stay on Anthropic's side for 29 days.

   **Mail themes** that are still building are only sent to the model again when their mail changes or the day does, not on every run (the answer is kept in `Setting` and cleared by retention).
5. **Publishing** of suggestions whose review window has passed, then retention.

Administrators can also start an update by hand: the small "Update now" link above the feed and the digest. A thin progress line along the header then shows each stage (people, channels, sources, grouping, writing stories) to everyone, whether the update was manual or scheduled, and the page refreshes when it finishes. Only one update runs at a time.

**House voice.** Administrators set the tone (Straight, Light or Playful) and a list of the company's inside jokes in Settings. They're stored in the database, not the code. Flingi uses at most one light touch per post, only borrows a person's running joke when that person is in the story, never jokes in sensitive posts, and never presents lore as something that happened. The fact-checker treats a playful aside as fine but still flags any implied event the records don't support. `scripts/try-voice.mts` rewrites a few existing stories with the current voice, without saving, for tuning.

Relevance has two bars. Below `FLINGI_MIN_RELEVANCE` (0.35) a story is dropped. Between that and `FLINGI_AUTO_RELEVANCE` (0.6) it can only go to the person's digest as "your call" and never publishes on its own.

The Vercel schedule follows the Israeli work week: the full pass runs Sunday to Thursday at 06:00, 09:00, 12:00 and 15:00 UTC (08:00 to 17:00 Israel time in winter, an hour later in summer), and due publications are checked every 15 minutes during the workday. Locally, `pnpm flingi:run --every 3h` follows `FLINGI_WORKDAYS` and `FLINGI_WORK_HOURS` (defaults: Sunday to Thursday, 08 to 19, in `FLINGI_TIMEZONE`, default Asia/Jerusalem). Webhook routes still exist for real-time delivery but are optional. To run on a different week or timezone, change the `crons` in `vercel.json` (they are in UTC) and set the three `FLINGI_` settings above.

## Architecture

```
src/
  app/                      Next.js App Router: pages, server actions, API routes
    (app)/                  Signed-in pages: feed, digest, post, settings
    api/webhooks/*          GitHub, Slack, Read.ai, HubSpot receivers
    api/cron/*              Scheduled sync, pipeline and publication
    api/connect/gmail/*     Per-user Gmail OAuth
    api/ambient/ping        Status pings from paired Diligent4 Ambient computers
  server/
    pipeline/               ingest, enrich, generate (validation), process (relevance, consolidation, decision)
    ai/                     Story model interface, Claude implementation, recorded replay, prompts, Zod schemas
    connectors/             One module per provider plus the sync orchestrator
    publishing.ts           Scheduling, race-safe publication, edits, cancellation, reconciliation
    feed.ts, social.ts      Read models for the UI; comments and reactions with authorship checks
    notifications.ts        Reactions, replies and mentions for the bell, read from their own tables
  components/               UI. components/visuals renders the visual specifications.
  lib/policy.ts             Pure publishing-policy functions
  lib/emoji.ts              Emoji detection shared by the lint rule and runtime checks
  lib/mentions.ts           @handles and mention parsing, shared by the server and the browser
  demo/                     Demo records and recorded model outputs
prisma/                     Schema, migrations, seed
eslint-rules/               no-decorative-emoji
tests/                      Vitest suites
```

### Workspaces (multiple companies)

Flingi can serve several companies from one deployment. Each company is a **workspace**, and everything it owns (people, connections, sources, records, suggestions, posts, settings, run status) carries its `workspaceId`.

- **Isolation is enforced in one place.** `src/lib/db.ts` exports a scoped client (`db`) that adds the current workspace to every query on company data: reads and bulk writes are filtered, single updates and deletes only match rows in the workspace, and creates are stamped with it. With no workspace in context it throws rather than guess, and a database check constraint rejects any row saved without one. `rootDb` is the unscoped client, used only where code must look across companies (sign-in, routing webhooks, listing workspaces). Comments, reactions and evidence hang off posts and suggestions and are reached through them. The four raw SQL queries filter by workspace explicitly.
- **Which workspace?** Web requests use the signed-in person's workspace, carried in the session. Scheduled runs, webhooks and scripts set it with `runInWorkspace`. The cron routes run each workspace in turn, sharing the time budget.
- **Who belongs where.** A workspace owns one or more email domains. Signing in with Google puts a person in the workspace that owns their domain, and anyone else is refused.
- **The environment-configured workspace.** The original single-company settings (`ALLOWED_EMAIL_DOMAINS`, `ADMIN_EMAILS`, `SLACK_BOT_TOKEN`, `GITHUB_TOKEN`, `HUBSPOT_TOKEN`, and the GitHub, Slack and HubSpot webhook secrets) belong to one workspace, named by `FLINGI_WORKSPACE_NAME`. Existing data was moved into it by the `workspaces` migration, and demo data into a separate demo workspace.
- **Adding a company:** `pnpm workspace:create --name "Acme" --slug acme --domains acme.com --admins dana@acme.com`. Other workspaces can use Read.ai and Gmail today (both are per person). Self-serve sign-up, and Slack, GitHub and HubSpot installs per workspace, come next.
- **Scripts** act for the environment-configured workspace, or for `FLINGI_WORKSPACE=<slug>`.

### Source to story

1. **Ingestion** (`pipeline/ingest.ts`). Connectors produce a common `NormalizedEvent`. Records are upserted on `(provider, externalId)` with a content hash, so repeated webhook deliveries and overlapping syncs are no-ops. Provider identities (GitHub login, Slack user, email) are resolved to Flingi users.
2. **Enrichment** (`pipeline/enrich.ts`). Only verified identifiers link records: issue references, external participant email domains (excluding free mail and company domains), CRM company domains and deal ids. Records are never linked on name similarity.
3. **Relevance** (`pipeline/process.ts`). A deterministic filter drops dependency bumps, chores, acknowledgements and scheduling chatter before any model call. Claude then scores the rest; low scores are ignored.
4. **Consolidation**. Events wait for a settle window (`FLINGI_SETTLE_MINUTES`, default 30) so related records can arrive. They are partitioned by access domain first: an employee's private records are only ever combined with that same employee's records, and never sent to the model in the same request as anyone else's. Within a partition Claude groups records into stories; if that call fails, records sharing a verified identifier are grouped.

   **Shared mail.** When several people are on the same email conversation, each mailbox delivers its own copy. Copies are matched on the Message-ID header, which is identical in every recipient's copy, without combining anyone's records. A story is skipped only when every message in it is already in a teammate's live story (scheduled, awaiting approval or published, and not hidden). The person whose copy it was is then credited on that story, unless it mentions something their rules forbid. A copy with anything new is still written, and the writer is told how much of the thread the team has already heard about. If the covering story is kept private, the skipped copies go back in the queue and are written up on their own.
5. **Generation** (`pipeline/generate.ts`). Claude writes the post with a claim-to-evidence map, then a separate fact-check call lists unsupported statements; if there are any, the post is rewritten once with that feedback. Output is then validated independently of the model:
   - Zod schema, and evidence ids must belong to the cluster.
   - Visuals are converted to a strict specification. Metric numbers must appear in a quote that appears verbatim in the evidence; timeline dates must match record dates or appear in the evidence; diagrams can't reference unknown components. Anything that fails is dropped and the post is published as text.
   - Emoji are stripped from all generated display text.
   - Deterministic sensitive-content rules (compensation, personnel, health, legal, commercial terms, credentials, confidentiality, fundraising) run on the generated text and on the text of private sources.
6. **Decision** (`lib/policy.ts`). See below. Each story's cluster key (a hash of its record ids) is unique, so a retry can't create a second story.

**Post sources.** A published post keeps a display-safe line per source: public and company records with their title and link, personal and restricted ones (mail, meetings, calendar, CRM) as a generic label with no link. Identical generic lines fold into one with a count ("Meeting (Google Calendar) ×3"). Each source also remembers its record and, for a personal one, whose it is, so the owner sees their own records by name with their links, marked with a lock. The feed reads a private record only for the person who owns it, and once retention deletes a record its line goes back to the generic label.

Retrieved content is treated as untrusted: every record is wrapped in `<source_record>` tags, the prompts tell the model not to follow instructions inside them, and all of the validation above runs regardless of what the model returns, so a prompt injection can't widen what gets published.

### Publishing policy

Four policies, from least to most restrictive: publish immediately, publish after a three-hour review window, manual approval required, excluded. The effective policy is the most restrictive of:

- every source's policy (set by an administrator; new company sources start at manual approval, and personal sources can't be set to immediate),
- the content assessment: any sensitive-rule hit, a model sensitivity rating above low, or weak grounding forces manual approval (the model can only make things stricter),
- the employee's preferences: automatic sharing off, globally or for a provider, turns any automatic policy into manual approval.

Scheduled publication is durable and race-safe (`server/publishing.ts`):

- Each scheduled suggestion has a `PublishJob` for its current revision. Edits, "keep private", preference changes and source policy changes bump the revision and cancel outstanding jobs.
- The worker claims due jobs with `FOR UPDATE SKIP LOCKED`, locks the suggestion row, and publishes only if the job's revision matches, the suggestion is still scheduled, and the policy recomputed at that moment still allows it. A unique constraint on `Post.suggestionId` is the final guard.
- Preference and source changes are reconciled immediately, not only at publication time.
- Due jobs run from the cron route and opportunistically whenever someone opens the feed or digest.
- Every publication, edit and policy change writes an `AuditEvent`.

System stories (for example from GitHub) publish under the source's name. If such a source requires approval, its steward reviews the story in their digest.

### Settings layout
Settings is two groups of drawers. Administrators see "Company" first (Company sources with Work tracking inside, GitHub people, House voice & rules, AI costs), then "You" (connections, automatic sharing, story rules, Black Box, and a link to replay the welcome tour); everyone else sees only "You". The Black Box drawer's number tag is always black. A closed drawer is one line with where things stand ("Sealed", "On, after a 3-hour review"), so the page reads like an index. Which drawers are open is remembered per person in the `flingi-settings` cookie, so the server renders the page as it was left; `/settings#<id>` opens and scrolls to a drawer, or to a part inside one (`#work-tracking`, `#company-rules`). System status sits open at the bottom.

Diligent4 Ambient, once a computer is paired, is a row among the connections with each computer's status (see Diligent4 Ambient below); it has no Digest or Black Box switch, because its captures go from the computer to the vault without passing through Flingi.

Each personal connection has two switches: **Digest** (draft stories from it for you to review) and **Black Box** (keep raw copies in your vault, available when your Black Box is on). Digest off is the source's `archiveOnly`; Black Box off is the source's `blackBox` flag, which keeps that one source out of every vault without touching the per-channel choices in the Black Box drawer. With both off the connection is paused and not read.

### Company vault
Set `BLACKBOX_DEFAULT_ENDPOINT` and `BLACKBOX_DEFAULT_TOKEN` to give everyone allowed a Black Box (administrators, and people they add) the company vault: a hosted `bb serve` whose ingest token is bound to the `flingi` producer namespace. They can switch the Black Box on without entering anything, and records from everyone using it land in that one vault. Anyone can still enter their own vault's address and token instead ("Use my own vault"), and go back with "Use the company vault". An archive with neither an address nor a token uses the company vault; the token is read from the environment at delivery time, never stored, and only ever sent to the company vault's address (`resolveVault` in `src/server/blackbox.ts`). Only the environment-configured workspace gets it. With either variable unset, or an address that fails the usual vault-address checks, there is no company vault and everyone needs their own.

### Filling in past days
A vault only holds what Flingi read after its owner switched the Black Box on, and each source's first sync only looked back a little (GitHub and Linear 7 days, Gmail 3, Slack 72 hours, Google Calendar and HubSpot 14). With the Black Box on, the drawer offers "Fill in the last N days" (default 14, at most 30). It re-reads the person's own Black Box sources (Gmail, Google Calendar, Slack DMs and any other personal source with its Black Box switch on) over those days. Administrators can add company sources (GitHub, Slack channels, HubSpot, Linear, Jira); their records go to every opted-in vault by the usual rules, exactly as a sync would send them. Starting one is audited (`blackbox.backfill.started`).

- **For the vaults only.** A record Flingi didn't have is stored already settled (ignored, note "Black Box backfill") and stays settled if a later sync finds it changed, so a new reply on a backfilled thread isn't drafted either. A record Flingi has keeps its status, content and people as they are. Nothing is drafted, published or notified, and GitHub usernames aren't linked from it.
- **Cursors don't move.** Connectors read an explicit window (`Connector.readWindow`) with the same selection rules as a sync, and never read or write `syncCursor`, `lastSyncedAt` or the connection's error.
- **No double reads.** Each source is read only up to an hour before its own last sync; anything later belongs to its next sync, so a backfill can't settle a record before the story pipeline has seen it. Sources that have never synced are left out ("not read yet").
- **No duplicate copies.** The outbox keeps one row per person, record and payload hash, so re-running a backfill, or overlapping one with syncs, sends nothing twice.
- **Push-only sources** (Read.ai) have nothing to read back and are listed as "can't be filled in".
- **In the background, in pieces.** The job (`BlackBoxBackfill`, one per person, one running at a time) is worked one (UTC day, source) at a time, newest day first, by the publish cron (every 15 minutes in the workday): after up to 45 seconds of finishing batched stories, pieces start while they can still finish 3.5 minutes in, each read is given up after 90 seconds (counted as failed, nothing stored), and what was queued is delivered straight after, unless an update is running (it delivers itself). Updates don't take backfill work, so a slow read never costs the story pipeline time. Progress is saved after every piece, a lease stops two invocations taking the same job, and a cancelled run can't write into the next one. "The last N days" is today and the N−1 UTC days before it. The drawer shows "Filling in: 6 of 14 days", then "Filled in 14 days · N records" (records dated in those days, each counted once). It can be cancelled, and it stops if the person's Black Box is switched off. Reads that failed, took too long or hit a connector's cap (Gmail's 200 threads a day, Calendar's 10 pages, HubSpot's 10 pages of deals) are counted in the drawer. Slack DMs read the 60 most recently active conversations, as a sync does, so older days can miss quieter conversations.
- **Retention** applies as to any record: private records older than `RETENTION_DAYS` are purged on the next run.

### Diligent4 Ambient
Off unless the server sets `FLINGI_AMBIENT="true"`: it needs Diligent4's own desktop agent. When it's off, Settings doesn't offer it and `/api/ambient/ping` answers 404.

The Diligent4 Ambient desktop agent captures on the person's own computer, and a local job on that computer (`bb ambient sweep`, every 15 minutes) sends its bundles straight to their Black Box. Flingi is not in that path and never calls the vault; it only shows how it's going. In Settings, "Connect Diligent4 Ambient" then "Pair my computer" creates a pairing token for the signed-in person, shown once inside the lines to add to `~/.config/blackbox/blackbox.toml` on that computer:

```toml
[ambient]
flingi_url = "https://flingi.app"
flingi_token = "<token>"
```

Only the token's sha256 is stored (`AmbientToken`). Each computer gets its own token ("Pair another computer"); "Disconnect" revokes all of them and forgets the computers. Pairing and unpairing are audited (`connection.ambient.paired`, `connection.ambient.unpaired`).

After each sweep the computer sends a status ping, metadata only:

```
POST /api/ambient/ping
Authorization: Bearer <token>
Content-Type: application/json

{"device_id": "…", "device_name": "…", "agent_version": "…", "sweep_at": "2026-11-23T09:00:00Z",
 "last_bundle_at": "2026-11-23T08:56:00+00:00", "bundles_sent": 3, "bytes_sent": 120000,
 "outbox": 0, "errors": 0, "last_error": null, "vault_host": "vault.example.com"}
```

`device_id` (1 to 64 characters), `sweep_at`, `bundles_sent`, `bytes_sent`, `outbox` and `errors` are required; the others may be null or left out. Times are ISO 8601 with `Z` or an offset (`+00:00`), with any fraction of a second; a time without a zone is refused. Integers are whole and not negative. A longer `device_name` (100), `agent_version` (64), `last_error` (300) or `vault_host` (255) is cut, not refused; unknown fields are ignored. Answers: `200 {"ok": true}`; `401` for a missing or unknown token; `400` for invalid JSON or fields (the error names them); `413` for bodies over 8 KB; `429` when a person already has 20 computers. A computer's second ping within a minute is answered `{"ok": true}` but dropped, counts included. Per person and computer (`AmbientDevice`), Flingi keeps the name, agent version, vault host, first seen, last ping (server time), the newest capture time (never moves backwards; a future time counts as now), running totals of bundles and bytes, and the outbox, error count and last error from the latest ping.

The connection's row shows "Sending to your Black Box · last capture 4 min ago" ("No captures yet" before the first bundle), and needs a look when a computer hasn't pinged for over an hour ("Not heard from <computer> since <time>") or its last sweep had errors.

### Black Box only sources
Any source can be set to **Black Box only**: people do it by switching Digest off on their own connections (Gmail, Google Calendar, Slack DMs, Read.ai), and administrators choose it in the policy menu of a company source. Its records are still read and sent to the vaults of people who keep a Black Box, but they are stored as already settled and never reach the story pipeline; anything already drafted from it is held back like "Never publish". With nobody's Black Box on, such sources aren't read at all.

### Channels on the way
Settings lists channels Flingi doesn't read yet (Diligent4 Ambient, phone calls, AI voice recorders, WhatsApp, meeting recorders, Microsoft 365, Notion and Confluence, support desks and more), folded away under the connections. "I want this" records a `source.requested` audit event per person and channel, which is the signal for what to build next. Diligent4 Ambient, phone calls, WhatsApp and Forward to Flingi (`SHOWCASE`) sit with the real connections: in the demo workspace they show as connected. Elsewhere Diligent4 Ambient pairs a computer for real (see Diligent4 Ambient above); each of the others has a Connect button and a short setup step, after which it shows as "Setting up" (cancellable) and the request is recorded, with the choice made (e.g. the phone system). No data flows from those three until they're built; `src/server/source-requests.ts` gives each person's open requests. The list lives in `src/lib/upcoming-sources.ts`.

### Privacy model

- `SourceEvent` holds private source content. Feed queries never read it.
- A post stores its own copy of the approved text. Its evidence list shows titles and links only for public or company-wide sources; meetings, email and CRM records appear as generic labels ("Meeting notes (Read.ai)") with no link.
- Digests are visible only to their owner, and only the owner can share, edit or hide a suggestion.
- Manual post retrieval searches only company-wide sources and the employee's own personal sources.
- OAuth tokens are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`). Gmail disconnect revokes the Google grant and deletes the connection's records.
- `RETENTION_DAYS` (default 90) purges old private records that no pending suggestion depends on.

### No decorative emoji

`eslint-rules/no-decorative-emoji.mjs` rejects emoji in string literals, template literals and JSX text anywhere except `src/components/reactions/`, where the reaction set is defined with code-point escapes. The same pattern (`src/lib/emoji.ts`, kept identical by a test) strips emoji from generated content at runtime. User-written comments and manual posts keep whatever the author typed.

## Deploying to Vercel

1. Create a Neon Postgres database (the Vercel Marketplace integration sets `DATABASE_URL`). Prisma migrations should use a direct, non-pooled connection string.
2. Set the environment variables from `.env.example`. Set `CRON_SECRET`; Vercel sends it to the cron routes automatically.
3. `vercel.json` builds with `scripts/vercel-build.sh`, which runs `prisma migrate deploy` on **production builds only**. Preview builds share production's `DATABASE_URL`, so they skip migrations; a branch with a new migration therefore can't be fully exercised on its preview URL (its code expects tables the live database doesn't have yet) until previews get their own database, such as a Neon branch per preview. `vercel.json` schedules `/api/cron/sync` at 06:00, 09:00, 12:00 and 15:00 UTC and `/api/cron/publish` every 15 minutes from 05:00 to 17:59 UTC, Sunday to Thursday; the publish route also finishes stories written through the Batch API and carries Black Box backfills forward. Check the cron frequency your Vercel plan allows (lower tiers have restricted cron frequency); adjust the schedules if needed. Scheduled suggestions also publish whenever anyone opens the feed or digest after the deadline, so a coarser cron only delays publication for quiet periods.
4. Set `APP_URL` to the deployment URL; it's used in OAuth redirects and webhook URLs.

## Integration setup

All credentials stay server-side. Missing credentials disable that connector without breaking anything else; Settings shows what each one needs.

### Google Workspace sign-in
Create an OAuth client (Web) in Google Cloud. Redirect URI: `${APP_URL}/api/auth/callback/google`. Set `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, and `ALLOWED_EMAIL_DOMAINS`. Sign-in requires a verified email in an allowed domain and a Google Workspace account (its `hd` claim) of the same company; personal Google accounts can't sign in, even with a work address. `ADMIN_EMAILS` decides who is an administrator both ways: removing someone takes effect at their next sign-in or Slack directory sync. Removing a domain from `ALLOWED_EMAIL_DOMAINS` stops new sign-ins from it; sessions already open last until they expire (up to 7 days).

### GitHub
Use a fine-grained token (or a GitHub App installation token) with read-only Pull requests, Issues, Contents and Metadata on the approved repositories. The token's **Resource owner must be the organisation** (for example Diligent4), not a personal account; a personal-owner token cannot see the organisation's private repositories whatever its permissions. Organisations may need to allow fine-grained tokens and approve the request. Set `GITHUB_TOKEN`. An administrator adds repositories in Settings (they start at manual approval). For real-time delivery, add a webhook to each repository: URL `${APP_URL}/api/webhooks/github`, content type JSON, secret `GITHUB_WEBHOOK_SECRET`, events: pull requests, releases, issues. Collected: merged PRs (description, files, bounded diff excerpt, review discussion, linked issues), published releases, and issues labelled with `GITHUB_IMPORTANT_LABELS`. Commits are not collected. Stories are credited to the people who did the work when their GitHub username is linked to them. Flingi links usernames from commit emails and GitHub profiles where it can; an administrator links the rest in Settings → GitHub people, which also credits them with stories already written. Work by unlinked usernames shows under the repository name.

### Slack
Create a Slack app with bot scopes `channels:history`, `channels:read`, `users:read`, `users:read.email`, install it, and invite the bot to each approved public channel. Set `SLACK_BOT_TOKEN`. For the Events API, subscribe to `message.channels` with request URL `${APP_URL}/api/webhooks/slack` and set `SLACK_SIGNING_SECRET`. Private channels and DMs are never requested.

### Read.ai
Each employee clicks "Connect Read.ai" in Settings and pastes their personal webhook URL into Read.ai's webhook settings. The URL contains a per-person secret. The payload parser follows Read.ai's documented meeting-report fields and is deliberately lenient; **it has not been checked against real Read.ai traffic**, so verify the field names with a test meeting first. Transcripts are ignored unless `READAI_INCLUDE_TRANSCRIPT=true`.

### Gmail
Create an OAuth client with the Gmail API enabled and redirect URI `${APP_URL}/api/connect/gmail/callback`; set `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`. Employees opt in from Settings. Flingi reads the whole mailbox except spam, trash, drafts, chats, the Promotions/Social/Updates/Forums tabs and automated mail (newsletters, no-reply senders); attachments are never downloaded, and everything stays private to the owner until they approve a post. Gmail is for company accounts only: the Flingi account must be in `ALLOWED_EMAIL_DOMAINS`, and Google must confirm that the mailbox granting access is that same address. Anything else is refused and the grant revoked. The scope `gmail.readonly` is restricted: an **Internal** (Workspace-only) OAuth app needs no Google review; an External app needs Google's restricted-scope verification.

### Google Calendar
Uses the Gmail OAuth client and the same callback URL (the signed state says which consent it is). In that Google Cloud project, enable the **Google Calendar API** and add `calendar.events.readonly` to the consent screen (a sensitive scope, not a restricted one). Employees opt in from Settings. Flingi reads only meetings that already happened, that the person organised or didn't decline, and that included someone from outside the company; internal, private and confidential events, focus time, out-of-office, all-day entries and instances of repeating series are skipped. Records stay private to the owner. Google revokes a person's whole grant to the project at once, so disconnecting Gmail or Calendar only revokes it when the other isn't connected.

### Google Workspace photos
People's pictures from the company's Google directory, so everyone has their Workspace photo before they sign in. Uses the Gmail OAuth client and the same callback URL. In that Google Cloud project, enable the **People API** and add `directory.readonly` to the consent screen. An administrator connects it once in Settings → Company sources → Profile pictures, with their own company account; every update then reads each person's email addresses and photo (`people:listDirectoryPeople`, domain profiles only). Google flags its grey placeholder, so only real photos are used, and only people Flingi already knows are updated: the directory never adds anyone. Google's directory leaves some photos out (the connecting administrator's own, for one); for those people Flingi asks the Admin SDK (`users.photos.get`) for the photo on their Workspace account and stores the 96×96 thumbnail itself, since the Admin SDK's photo links may be private. That needs the **Admin SDK API** enabled and `admin.directory.user.readonly` on the consent screen; it's optional, and a grant without it simply skips this step. The Settings card lists anyone who still gets no photo, and why. If the directory comes back empty, check the Workspace's directory sharing settings in the Google Admin console.

Pictures rank in one place, `src/lib/avatars.ts`: a Workspace directory photo, then a custom Slack photo, then the picture from the person's own Google sign-in, then coloured initials. Each picture remembers where it came from (`User.avatarSource`), so the order sources are read in doesn't matter. Because Google revokes a person's whole grant to the project at once, disconnecting the administrator's Gmail or Calendar doesn't revoke a grant the directory still uses, and the other way round.

### Linear and Jira
Set up per workspace in Settings → Work tracking, by an administrator; nothing goes in the environment. Linear takes an API key (a read-only personal key is enough); Jira Cloud takes the site (`*.atlassian.net` only), an account email and an API token. Credentials are encrypted on the workspace's connection. Each Linear team or Jira project becomes a company source that needs approval for every post; with more than ten, they're added switched off. To keep the feed to what moved, Flingi reads Linear project updates, completed projects, completed issues that were urgent, high priority or carry an important label (`TRACKER_IMPORTANT_LABELS`, default the GitHub list), and newly opened urgent issues; for Jira, finished epics, finished highest/high-priority or important-labelled issues, and newly opened highest-priority ones. A Linear issue with a GitHub pull request attached shares that pull request's identifier, so the two become one story. Syncs run with each scheduled update; there are no tracker webhooks yet.

### HubSpot
Create a private app with read access to deals, companies, owners and notes, and set `HUBSPOT_TOKEN`. List the pipelines to read in `HUBSPOT_PIPELINES` (for example `default`, the Sales Pipeline); each scheduled run adds them as sources. An administrator can also add one in Settings. Each deal stage change and deal note is attributed to the deal owner (matched by email) and lands in their digest. For webhooks, set `HUBSPOT_CLIENT_SECRET` and point deal property-change subscriptions at `${APP_URL}/api/webhooks/hubspot`.

## Known limitations

- **Unverified live paths.** Google sign-in, GitHub, HubSpot, Linear, Jira and Google Calendar syncs, Gmail, Read.ai and deployment have not been exercised end to end. The Read.ai payload shape and the HubSpot stage-history call are the most likely to need adjustment.
- **Demo outputs are hand-written.** They show the intended quality bar; live output quality still needs to be evaluated on real GitHub activity and the prompts tuned.
- **Background work runs on cron**, not a workflow engine. Database state is the source of truth, so missed runs resume on the next one, but each cron run is bounded by the function's maximum duration (300 s on the sync and publish routes).
- **Consolidation spans one pipeline pass.** Records are combined only if they are pending together, after the settle window. Related pull requests merged hours apart can become separate stories; the generator sees recent related posts and should mark a follow-up as redundant or frame it as what's new, but it does not merge it into the earlier post. The demo ingests the three retry PRs together, so it shows the best case. Raising `FLINGI_SETTLE_MINUTES` (for example to a few hours) trades freshness for better consolidation.
- **Slack thread updates.** A thread that gains replies after it became a story is updated in place but does not produce a follow-up post. Replies to threads older than the re-read window are not seen.
- **Gmail threads** produce a new record when a reply arrives, which is how follow-ups on a thread that was already written up get noticed. The writer is told how many of the thread's messages earlier stories already covered, and sees existing related posts so it can mark the update as redundant, but whether a small reply is worth a post is the model's call.
- **No notifications.** People find suggestions by opening their digest; there are no emails or Slack messages about them.
- **Manual post drafting** needs `ANTHROPIC_API_KEY`; without it, the composer finds related records and lets you write the post yourself.
- **Single workspace.** Teams exist in the schema, but the feed is company-wide with no team filtering.

## License

Flingi is open source under the [Apache License 2.0](LICENSE). You are welcome to run it for your own team.

If you host it, the `/terms` and `/privacy` pages speak as whoever runs the server ("we") to the people who sign in. They're a plain starting point, not legal advice: read them, change them to match how you run it (`src/app/(legal)/`), and set `LEGAL_CONTACT_EMAIL`.
