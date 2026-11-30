import { requireUser } from "@/server/session";
import { db } from "@/lib/db";
import { env, aiConfigured } from "@/lib/env";
import { connectors } from "@/server/connectors";
import { companyEmail } from "@/server/connectors/gmail";
import { calendarConfigured } from "@/server/connectors/gcal";
import { directoryConfigured, directoryStatus } from "@/server/google-directory";
import { slackDmsConfigured } from "@/server/connectors/slack-dms";
import {
  PreferencesForm,
  DigestPingsForm,
  ConnectionsPanel,
  GithubPeopleAdmin,
  SourcesAdmin,
  StoryRulesForm,
  TrackersAdmin,
  UpcomingSources,
  VoiceForm,
  BlackBoxForm,
  GoogleDirectoryAdmin,
} from "./settings-client";
import { githubDirectory } from "@/server/github-people";
import { ReplayWelcomeButton } from "@/components/welcome/welcome";
import { collapseQuietWeeks, costSummary, type CostSummary } from "@/server/ai-costs";
import { blackBoxAccessList, blackBoxAllowed, blackBoxStatus } from "@/server/blackbox";
import { blackBoxRoster } from "@/server/blackbox-roster";
import { Provider } from "@/generated/prisma/enums";
import { getCompanyRules } from "@/server/rules";
import { getVoice } from "@/server/voice";
import { cookies } from "next/headers";
import { providerLabel } from "@/components/welcome/labels";
import { SHOWCASE } from "@/lib/upcoming-sources";
import { Drawer, DrawerGroup, SettingsDrawers } from "./drawers";
import { requestedSourceKeys } from "@/server/source-requests";
import { ambientConnection, ambientEnabled } from "@/server/ambient";
import { backfillStatus } from "@/server/backfill";
import { DRAWERS_COOKIE } from "@/lib/settings-drawers";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; connected?: string }> }) {
  const user = await requireUser();
  const { error, connected } = await searchParams;
  const isAdmin = user.role === "ADMIN";

  const myConnections = await db.connection.findMany({
    where: { userId: user.id },
    include: {
      sources: {
        select: {
          id: true,
          name: true,
          externalId: true,
          policy: true,
          archiveOnly: true,
          blackBox: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  const slackLinked = (await db.providerIdentity.count({ where: { userId: user.id, provider: "SLACK" } })) > 0;
  const voice = await getVoice();
  const requested = [...(await requestedSourceKeys(user.id))];
  const [blackBox, roster, blackBoxAccess, backfill] = await Promise.all([blackBoxStatus(user.id), blackBoxRoster(), isAdmin ? blackBoxAccessList() : null, backfillStatus(user.id)]);
  const companyRules = isAdmin ? await getCompanyRules() : [];
  const orgSources = isAdmin
    ? await db.source.findMany({
        where: { connection: { userId: null } },
        include: {
          connection: {
            select: { isDemo: true, lastSyncedAt: true, lastError: true },
          },
        },
        orderBy: [{ provider: "asc" }, { name: "asc" }],
      })
    : [];

  const trackers = isAdmin
    ? await db.connection.findMany({
        where: {
          provider: { in: ["LINEAR", "JIRA"] },
          userId: null,
          isDemo: false,
        },
        orderBy: { createdAt: "asc" },
      })
    : [];

  const github = isAdmin ? await githubDirectory() : null;
  const googleDirectory = isAdmin ? await directoryStatus() : null;
  const costs = isAdmin ? await costSummary() : null;

  const status = Object.fromEntries(Object.entries(connectors).map(([p, c]) => [p, { configured: c!.configured(), requirements: c!.requirements }]));
  // Linear and Jira keep their credentials on the workspace's connection, not in the environment.
  const trackerCount = await db.connection.count({
    where: {
      provider: { in: ["LINEAR", "JIRA"] },
      userId: null,
      isDemo: false,
      accessTokenEnc: { not: null },
    },
  });
  for (const p of ["LINEAR", "JIRA"] as const) {
    const has =
      trackerCount > 0 &&
      (await db.connection.count({
        where: {
          provider: p,
          userId: null,
          isDemo: false,
          accessTokenEnc: { not: null },
        },
      })) > 0;
    status[p] = { ...status[p], configured: has };
  }

  // Which drawers are open, as this person left them (see drawers.tsx). First visit: just the connections.
  const cookieOpen = (await cookies()).get(DRAWERS_COOKIE)?.value;
  const initialOpen = new Set(cookieOpen !== undefined ? decodeURIComponent(cookieOpen).split(".").filter(Boolean) : ["connections"]);
  if (error || connected) initialOpen.add("connections");

  // What each closed drawer says about itself.
  const showcase = user.isDemo;
  // Demo people see Ambient as a showcase; everyone else pairs a real computer.
  const ambientOn = ambientEnabled();
  const ambient = showcase || !ambientOn ? null : await ambientConnection(user.id);
  const myLabels = [...new Set([...myConnections.map((c) => providerLabel(c.provider)), ...(ambient ? ["Diligent4 Ambient"] : [])])];
  // Ambient pairs for real now, so an old request for it no longer counts as "setting up".
  const settingUp = SHOWCASE.filter((x) => !showcase && x.key !== "ambient" && requested.includes(x.key)).map((x) => x.name);
  const connectionSummary =
    [...myLabels, ...(showcase ? SHOWCASE.map((x) => x.name) : [])].join(" · ") +
      (settingUp.length ? `${myLabels.length ? " · " : ""}${settingUp.length} setting up` : "") || "Nothing connected yet";
  const connectionErrors = myConnections.filter((c) => c.lastError && !c.isDemo).length + (ambient?.attention ? 1 : 0);
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const bbAllowed = blackBoxAllowed(user);
  const sourceErrors = orgSources.filter((x) => x.connection.lastError && !x.connection.isDemo).length;
  let index = 0;
  const next = () => ++index;

  const companyAccount = await companyEmail(user.email);
  const gmailOk = status.GMAIL.configured && companyAccount;
  const calendarOk = calendarConfigured() && companyAccount;
  const youIds = ["connections", "sharing", "story-rules", "black-box"];
  const companyIds = ["sources", ...(github ? ["github-people"] : []), "voice-rules", ...(costs ? ["ai-costs"] : [])];
  const renderYou = () => (
    <DrawerGroup label="You" note="Only you see these" ids={youIds}>
      <Drawer
        id="connections"
        index={next()}
        title="Your connections"
        description="Private to you. Nothing is shared without passing review."
        summary={connectionErrors ? `${plural(connectionErrors, "connection")} need a look` : connectionSummary}
        tone={connectionErrors ? "attention" : "neutral"}
      >
        <ConnectionsPanel
          appUrl={env.appUrl}
          gmailConfigured={gmailOk}
          calendarConfigured={calendarOk}
          slackDmsConfigured={slackDmsConfigured()}
          blackBoxOn={Boolean(blackBox.archive?.enabled)}
          showcase={showcase}
          settingUp={requested.filter((k) => k !== "ambient" && SHOWCASE.some((x) => x.key === k))}
          ambient={ambient}
          ambientAvailable={ambientOn}
          connections={myConnections.map((c) => ({
            id: c.id,
            provider: c.provider,
            label: c.label,
            isDemo: c.isDemo,
            lastSyncedAt: c.lastSyncedAt?.toISOString() ?? null,
            lastError: c.lastError,
            webhookSecret: c.provider === "READAI" ? c.webhookSecret : null,
            sources: c.sources,
          }))}
        />
        <UpcomingSources hide={SHOWCASE.map((x) => x.key)} requested={requested} />
      </Drawer>

      <Drawer
        id="sharing"
        index={next()}
        title="Automatic sharing"
        description="Safe updates share after a 3-hour review window. Off means everything waits for you."
        summary={
          user.autoPublish
            ? user.autoPublishDisabledOn.length
              ? `On, except ${plural(user.autoPublishDisabledOn.length, "source")}`
              : "On, after a 3-hour review"
            : "Off: everything waits for you"
        }
        tone={user.autoPublish ? "good" : "neutral"}
      >
        <PreferencesForm key={`${user.autoPublish}`} autoPublish={user.autoPublish} disabledOn={user.autoPublishDisabledOn} />
      </Drawer>

      <Drawer
        id="pings"
        index={next()}
        title="Slack pings"
        description="A direct message from Flingi when new updates land in your digest. It says how many, never what they say."
        summary={!user.digestPings ? "Off" : slackLinked ? "On" : "On, once your Slack account is linked"}
        tone={user.digestPings && slackLinked ? "good" : "neutral"}
      >
        <DigestPingsForm key={`${user.digestPings}`} on={user.digestPings} slackLinked={slackLinked} />
      </Drawer>

      <Drawer
        id="story-rules"
        index={next()}
        title="Your story rules"
        description="How much stories about your work may say, and anything they must never mention."
        summary={`${user.privateDetail.charAt(0).toUpperCase()}${user.privateDetail.slice(1)} detail · ${user.storyRules.length ? plural(user.storyRules.length, "rule") : "no rules"}`}
      >
        <StoryRulesForm key={user.privateDetail} scope="personal" detail={user.privateDetail} rules={user.storyRules} />
      </Drawer>

      <Drawer
        id="black-box"
        index={next()}
        sealed
        title="Black Box"
        description={
          blackBox.companyVault
            ? "Your own sealed record of your work, kept in the company vault or one you control. Off unless you turn it on."
            : "Your own sealed record of your work, kept in a vault you control. Off unless you turn it on."
        }
        summary={
          blackBox.archive?.lastError
            ? "Vault needs a look"
            : !bbAllowed
              ? "Trial only"
              : blackBox.archive?.enabled && !blackBox.vault
                ? "On · no vault set"
                : blackBox.archive?.enabled
                  ? `Sealed · ${blackBox.archive.deliveredCount} kept${blackBox.vault?.isDefault ? " · company vault" : ""}`
                  : "Off"
        }
        tone={blackBox.archive?.lastError || (blackBox.archive?.enabled && !blackBox.vault) ? "attention" : blackBox.archive?.enabled ? "good" : "neutral"}
      >
        <BlackBoxForm
          enabled={blackBox.archive?.enabled ?? false}
          endpoint={blackBox.archive?.endpoint ?? ""}
          hasToken={Boolean(blackBox.archive?.tokenEnc)}
          companyVault={blackBox.companyVault}
          hasVault={Boolean(blackBox.vault)}
          includeTeam={blackBox.archive?.includeTeam ?? true}
          excluded={blackBox.archive?.excludedProviders ?? []}
          providers={Object.values(Provider).filter((p) => p !== "MANUAL")}
          deliveredCount={blackBox.archive?.deliveredCount ?? 0}
          lastDeliveredAt={blackBox.archive?.lastDeliveredAt?.toISOString() ?? null}
          lastError={blackBox.archive?.lastError ?? null}
          pending={blackBox.pending}
          rejected={blackBox.rejected}
          meId={user.id}
          roster={roster}
          allowed={bbAllowed}
          access={blackBoxAccess}
          isAdmin={isAdmin}
          backfill={backfill}
        />
      </Drawer>

      {/* Not a setting: just a way back into the tour, so it sits under the drawers rather than in one. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-1 pt-5">
        <p className="min-w-0 flex-1 basis-56 text-[14px] text-ink/60">How the Feed, your Digest and automatic sharing work, and your choices for them.</p>
        <ReplayWelcomeButton />
      </div>
    </DrawerGroup>
  );
  const renderCompany = () => (
    <DrawerGroup label="Company" note="You're an administrator" ids={companyIds}>
      <Drawer
        id="sources"
        index={next()}
        title="Company sources"
        description="What Flingi may read, and Linear and Jira for the whole company. New sources need approval for every post until you change it; Black Box only reads a source for people's vaults and never posts from it."
        summary={
          sourceErrors || trackers.some((t) => t.lastError) || googleDirectory?.lastError
            ? `${plural(sourceErrors + trackers.filter((t) => t.lastError).length + (googleDirectory?.lastError ? 1 : 0), "source")} with errors`
            : `${plural(orgSources.length, "source")} · ${orgSources.filter((x) => x.enabled).length} read${trackers.length ? ` · ${trackers.map((t) => providerLabel(t.provider)).join(", ")}` : ""}`
        }
        tone={sourceErrors || trackers.some((t) => t.lastError) || googleDirectory?.lastError ? "attention" : "neutral"}
      >
        <SourcesAdmin
          status={status}
          sources={orgSources.map((s) => ({
            id: s.id,
            provider: s.provider,
            name: s.name,
            policy: s.policy,
            enabled: s.enabled,
            archiveOnly: s.archiveOnly,
            visibility: s.visibility,
            isDemo: s.connection.isDemo,
            lastError: s.connection.lastError,
          }))}
        />
        <SubHeading id="work-tracking" title="Work tracking" note="Linear and Jira. Only the work that moved comes in, not every ticket." />
        <TrackersAdmin
          trackers={trackers.map((t) => ({
            id: t.id,
            provider: t.provider as "LINEAR" | "JIRA",
            label: t.label,
            lastSyncedAt: t.lastSyncedAt?.toISOString() ?? null,
            lastError: t.lastError,
          }))}
        />
        <SubHeading id="profile-pictures" title="Profile pictures" note="Everyone's Google Workspace photo, before they sign in. It replaces Slack photos and sign-in pictures." />
        <GoogleDirectoryAdmin configured={directoryConfigured() && companyAccount} status={googleDirectory} />
      </Drawer>

      {github && (
        <Drawer
          id="github-people"
          index={next()}
          title="GitHub people"
          description="Who's who on GitHub. Linked people get credit for their pull requests; unlinked work shows under the repository."
          summary={`${github.people.filter((p) => p.logins.length).length} linked${github.unlinked.length ? ` · ${github.unlinked.length} unlinked` : ""}`}
          tone={github.unlinked.length ? "attention" : "neutral"}
        >
          <GithubPeopleAdmin people={github.people} unlinked={github.unlinked} />
        </Drawer>
      )}

      <Drawer
        id="voice-rules"
        index={next()}
        title="House voice & rules"
        description="How Flingi sounds, the running jokes it may borrow from, and the rules every story follows, whoever it's about."
        summary={`${voice.tone.charAt(0).toUpperCase()}${voice.tone.slice(1)}${voice.lore.length ? ` · ${plural(voice.lore.length, "inside joke")}` : ""} · ${companyRules.length ? plural(companyRules.length, "rule") : "no rules yet"}`}
      >
        <VoiceForm tone={voice.tone} lore={voice.lore} />
        <SubHeading id="company-rules" title="Company rules" note="Rules every story follows, whoever it's about." />
        <StoryRulesForm scope="company" rules={companyRules} />
      </Drawer>

      {costs && (
        <Drawer
          id="ai-costs"
          index={next()}
          title="AI costs"
          description="What Claude has cost, estimated from the tokens each update and each drafted post used."
          summary={`${usd(costs.thisMonthUsd)} this month`}
        >
          <Costs costs={costs} />
        </Drawer>
      )}
    </DrawerGroup>
  );

  return (
    <SettingsDrawers initialOpen={[...initialOpen]}>
      <div className="space-y-9 pt-5">
        <div className="px-1">
          <h1 className="text-[44px] leading-none font-semibold tracking-[-0.04em]">Settings</h1>
          {error && (
            <p className="mt-2 rounded-lg d-shape bg-destructive py-2 pr-5 pl-3 text-[15px] text-white">Connection failed ({error.replace(/_/g, " ")}).</p>
          )}
          {connected && <p className="mt-2 rounded-lg d-shape bg-lime py-2 pr-5 pl-3 text-[15px] text-ink">Connected {connected}.</p>}
        </div>

        {/* Administrators see the company first; numbers follow the order on the page. */}
        {isAdmin ? (
          <>
            {renderCompany()}
            {renderYou()}
          </>
        ) : (
          renderYou()
        )}

        <section aria-labelledby="system-status" className="border-t-[3px] border-ink/15 px-1 pt-4">
          <h2 id="system-status" className="eyebrow mb-2 text-[11px] text-ink/55">
            System status
          </h2>
          <ul className="space-y-1 border-l-[3px] border-ink/20 py-1 pl-4 font-mono text-[12px] text-ink/70">
            <li>AI story generation: {aiConfigured() ? `on (${env.anthropicModel})` : "off (set ANTHROPIC_API_KEY)"}</li>
            {Object.entries(status).map(([p, s]) => (
              <li key={p}>
                {providerLabel(p)}: {s.configured ? "credentials configured" : `not configured. Needs ${s.requirements.join("; ")}`}
              </li>
            ))}
          </ul>
        </section>

        <p className="flex gap-3 px-1 text-[12px] text-ink/35">
          <a href="/privacy" className="hover:text-ink/70">
            Privacy
          </a>
          <a href="/terms" className="hover:text-ink/70">
            Terms
          </a>
        </p>
      </div>
    </SettingsDrawers>
  );
}

/** A titled part inside a drawer, with its own anchor so links can land on it. */
function SubHeading({ id, title, note }: { id: string; title: string; note?: string }) {
  return (
    <div id={id} data-drawer-part className="mt-7 mb-3 scroll-mt-24 px-1">
      <h4 className="text-[17px] font-semibold tracking-[-0.02em]">{title}</h4>
      {note && <p className="text-[13.5px] text-ink/60">{note}</p>}
    </div>
  );
}

const usd = (n: number) => (n > 0 && n < 0.005 ? "<$0.01" : `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`);
const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
const MODEL_LABEL: Record<string, string> = {
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
};

const MODEL_COLOR: Record<string, string> = {
  "claude-opus-5-5": "bg-indigo",
  "claude-sonnet-5-5": "bg-sky",
  "claude-haiku-5-5": "bg-lime",
};
const dayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
const timeLabel = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });

/** Administrators: Claude spend by month, week, run and model, with the average per update and per drafted post. */
function Costs({ costs }: { costs: CostSummary }) {
  if (!costs.since) {
    return (
      <div className="d-card border-[3px] border-ink bg-sheet px-5 py-4 pr-8 text-[15px] text-ink/65">
        Nothing recorded yet. Costs are recorded from the next update on.
      </div>
    );
  }
  const since = new Date(costs.since);
  const now = new Date();
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  // A month that ended before recording began wasn't $0; it wasn't measured.
  const lastMonthRecorded = since.getTime() < monthStart;
  const totals: Array<[string, number | null]> = [
    ["This month", costs.thisMonthUsd],
    ["Last month", lastMonthRecorded ? costs.lastMonthUsd : null],
    [`Since ${dayLabel(costs.since)}`, costs.totalUsd],
  ];
  const max = Math.max(0.01, ...costs.weeks.map((w) => w.usd));
  const weekRows = collapseQuietWeeks(costs.weeks);
  // costs.weeks always ends at the current week, so the first two starts are this week and last week.
  const weekLabel = (start: string) => (start === costs.weeks[0]?.start ? "This week" : start === costs.weeks[1]?.start ? "Last week" : dayLabel(start));
  const runMax = Math.max(0.01, ...costs.recent.map((e) => e.usd));
  const recentModels = [...new Set(costs.recent.flatMap((e) => e.models.map((m) => m.model)))];
  return (
    <div className="d-card divide-y-[3px] divide-ink/10 border-[3px] border-ink bg-sheet pr-6">
      <dl className="grid grid-cols-3 gap-3 px-5 py-4">
        {totals.map(([label, value]) => (
          <div key={label}>
            <dt className="eyebrow text-[10px] text-ink/50">{label}</dt>
            {value === null ? (
              <dd className="mt-1 text-[24px] font-semibold tracking-[-0.03em] text-ink/30" title="Recording began this month">
                –<span className="ml-1.5 align-middle text-[12px] font-normal tracking-normal text-ink/50">not recorded</span>
              </dd>
            ) : (
              <dd className="mt-1 text-[24px] font-semibold tracking-[-0.03em] tabular-nums">{usd(value)}</dd>
            )}
          </div>
        ))}
      </dl>
      <div className="px-5 py-4">
        <h3 className="eyebrow mb-3 text-[10px] text-ink/50">By week</h3>
        <ul className="space-y-1.5">
          {weekRows.map((w) =>
            w.type === "quiet" ? (
              <li key={w.from} className="flex items-center gap-3 text-[13px] text-ink/45">
                <span className="w-16 shrink-0" />
                <span className="hidden flex-1 border-t border-dashed border-ink/20 sm:block" />
                <span className="min-w-0 flex-1 text-center sm:flex-none">
                  {w.weeks} weeks with no cost · {dayLabel(w.from)} to {dayLabel(w.to)}
                </span>
                <span className="hidden flex-1 border-t border-dashed border-ink/20 sm:block" />
                <span className="w-14 shrink-0" />
              </li>
            ) : (
              <li key={w.start} className="flex items-center gap-3 text-[13px]">
                <span className="w-16 shrink-0 text-ink/55 tabular-nums">{weekLabel(w.start)}</span>
                <span className="flex h-3 min-w-0 flex-1 overflow-hidden rounded-full bg-ink/8" title={`Updates ${usd(w.update)} · Drafts ${usd(w.compose)}`}>
                  <span className="h-full bg-indigo" style={{ width: `${(w.update / max) * 100}%` }} />
                  <span className="h-full bg-pink" style={{ width: `${(w.compose / max) * 100}%` }} />
                </span>
                <span className={`w-14 shrink-0 text-right tabular-nums ${w.usd > 0 ? "font-medium" : "text-ink/40"}`}>{usd(w.usd)}</span>
              </li>
            ),
          )}
        </ul>
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink/55">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-indigo" /> Updates
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-pink" /> Drafting posts
          </span>
          <span>Weeks start on Monday (UTC).</span>
        </p>
      </div>
      {costs.recent.length > 0 && (
        <div className="px-5 py-4">
          <h3 className="eyebrow mb-3 text-[10px] text-ink/50">Recent runs</h3>
          <ul className="space-y-2">
            {costs.recent.map((e) => (
              <li key={`${e.kind}:${e.at}`} className="text-[13px]">
                <div className="flex items-center gap-3">
                  <span className="w-28 shrink-0 text-ink/55 tabular-nums">{timeLabel(e.at)}</span>
                  <span className="hidden w-14 shrink-0 text-ink/55 sm:inline">{e.kind === "update" ? "Update" : "Draft"}</span>
                  <span
                    className="flex h-3 min-w-0 flex-1 overflow-hidden rounded-full bg-ink/8"
                    title={e.models.map((m) => `${MODEL_LABEL[m.model] ?? m.model} ${usd(m.usd)} (${m.calls} ${m.calls === 1 ? "call" : "calls"})`).join(" · ")}
                  >
                    {e.models.map((m) => (
                      <span key={m.model} className={`h-full ${MODEL_COLOR[m.model] ?? "bg-tangerine"}`} style={{ width: `${(m.usd / runMax) * 100}%` }} />
                    ))}
                  </span>
                  <span className="w-14 shrink-0 text-right font-medium tabular-nums">{usd(e.usd)}</span>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink/55">
            {recentModels.map((m) => (
              <span key={m} className="inline-flex items-center gap-1.5">
                <span className={`size-2.5 rounded-full ${MODEL_COLOR[m] ?? "bg-tangerine"}`} /> {MODEL_LABEL[m] ?? m}
              </span>
            ))}
            <span>Times in UTC. Hover a bar for the split.</span>
          </p>
        </div>
      )}
      <div className="overflow-x-auto px-5 py-4">
        <h3 className="eyebrow mb-2 text-[10px] text-ink/50">By model</h3>
        <table className="w-full text-[13px] tabular-nums">
          <thead className="text-left text-ink/50">
            <tr>
              <th className="py-1 font-medium">Model</th>
              <th className="py-1 text-right font-medium">Calls</th>
              <th className="py-1 text-right font-medium">In</th>
              <th className="py-1 text-right font-medium">Cached</th>
              <th className="py-1 text-right font-medium">Out</th>
              <th className="py-1 text-right font-medium">Cost</th>
              <th className="py-1 text-right font-medium">Share</th>
            </tr>
          </thead>
          <tbody>
            {costs.byModel.map((m) => (
              <tr key={m.model} className="border-t border-ink/10">
                <td className="py-1.5 font-medium">{MODEL_LABEL[m.model] ?? m.model}</td>
                <td className="py-1.5 text-right">{m.calls}</td>
                <td className="py-1.5 text-right">{tokens(m.input)}</td>
                <td className="py-1.5 text-right">{tokens(m.cacheRead)}</td>
                <td className="py-1.5 text-right">{tokens(m.output)}</td>
                <td className="py-1.5 text-right font-semibold">{usd(m.usd)}</td>
                <td className="py-1.5 text-right text-ink/55">
                  {costs.totalUsd > 0 ? (m.usd > 0 && m.usd / costs.totalUsd < 0.005 ? "<1%" : `${Math.round((m.usd / costs.totalUsd) * 100)}%`) : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-5 py-3 text-[13px] text-ink/60">
        {costs.updates.count} {costs.updates.count === 1 ? "update" : "updates"}, about {usd(costs.updates.averageUsd)} each
        {costs.compose.count > 0 &&
          ` · ${costs.compose.count} drafted ${costs.compose.count === 1 ? "post" : "posts"}, about ${usd(costs.compose.averageUsd)} each`}
        . Estimates at list prices; your Anthropic invoice is the exact figure.
      </p>
    </div>
  );
}
