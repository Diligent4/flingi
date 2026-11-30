"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Copy, Check, X, ChevronDown, Monitor, Phone, Mic, MessageCircle, Mail, Video, MessagesSquare, FileText, FolderOpen, LifeBuoy, Handshake, Siren, PenTool, ListChecks, Forward, Contact } from "lucide-react";
import { SHOWCASE, UPCOMING_SOURCES, type UpcomingSource } from "@/lib/upcoming-sources";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SourceIcon } from "@/components/source-icon";
import { Avatar } from "@/components/avatar";
import type { RosterEntry, RosterSource } from "@/server/blackbox-roster";
import type { blackBoxAccessList } from "@/server/blackbox";
import { updateDigestPingsAction, updatePreferencesAction } from "@/app/actions";
import { ReadAiSetup } from "./readai-setup";
import { useDrawerOpen } from "./drawers";
import type { AmbientDeviceView } from "@/server/ambient";
import type { backfillStatus } from "@/server/backfill";
import type { DirectoryCounts, DirectoryStatus } from "@/server/google-directory";
import {
  addSourceAction,
  connectJiraAction,
  connectLinearAction,
  disconnectAction,
  disconnectGoogleDirectoryAction,
  readGoogleDirectoryNowAction,
  enableReadAiAction,
  pairAmbientAction,
  unpairAmbientAction,
  linkGithubLoginAction,
  unlinkGithubLoginAction,
  saveBlackBoxAction,
  startBackfillAction,
  cancelBackfillAction,
  setBlackBoxAccessAction,
  testBlackBoxAction,
  updateCompanyRulesAction,
  updateMyStoryRulesAction,
  requestSourceAction,
  withdrawSourceRequestAction,
  setMySourceUseAction,
  updateSourceAction,
  updateVoiceAction,
} from "./actions";

const PROVIDERS = [
  { id: "GITHUB", label: "GitHub" },
  { id: "SLACK", label: "Slack" },
  { id: "READAI", label: "Read.ai" },
  { id: "GMAIL", label: "Gmail" },
  { id: "HUBSPOT", label: "HubSpot" },
  { id: "LINEAR", label: "Linear" },
  { id: "JIRA", label: "Jira" },
  { id: "GCAL", label: "Google Calendar" },
] as const;

const POLICY_LABELS: Record<string, string> = {
  IMMEDIATE: "Publish immediately",
  REVIEW_WINDOW: "Publish after 3-hour review",
  MANUAL: "Manual approval required",
  EXCLUDED: "Never publish",
  ARCHIVE_ONLY: "Black Box only",
};

function Card({ children }: { children: React.ReactNode }) {
  return <div className="d-card divide-y-[3px] divide-ink/10 border-[3px] border-ink bg-sheet pr-6">{children}</div>;
}

export function PreferencesForm({ autoPublish, disabledOn }: { autoPublish: boolean; disabledOn: string[] }) {
  const [auto, setAuto] = useState(autoPublish);
  const [off, setOff] = useState(new Set(disabledOn));
  const [pending, start] = useTransition();
  const save = (a: boolean, o: Set<string>) => start(async () => void (await updatePreferencesAction(a, [...o])));

  return (
    <Card>
      <label className="flex items-center gap-4 px-5 py-4">
        <span className="flex-1">
          <span className="block text-[14.5px] font-medium">Share safe updates automatically</span>
          <span className="block text-[13px] text-muted-foreground">You can always edit, share early, or keep a suggestion private during the review window.</span>
        </span>
        <Switch
          checked={auto}
          disabled={pending}
          onCheckedChange={(v) => {
            setAuto(v);
            save(v, off);
          }}
        />
      </label>
      {auto &&
        PROVIDERS.filter((p) => p.id !== "GITHUB").map((p) => (
          <label key={p.id} className="flex items-center gap-3 px-5 py-3 text-[14px]">
            <SourceIcon provider={p.id} className="size-4 text-muted-foreground" />
            <span className="flex-1">{p.label}</span>
            <Switch
              checked={!off.has(p.id)}
              disabled={pending}
              aria-label={`Automatic sharing from ${p.label}`}
              onCheckedChange={(v) => {
                const next = new Set(off);
                if (v) next.delete(p.id);
                else next.add(p.id);
                setOff(next);
                save(auto, next);
              }}
            />
          </label>
        ))}
    </Card>
  );
}

export function DigestPingsForm({ on, slackLinked }: { on: boolean; slackLinked: boolean }) {
  const [value, setValue] = useState(on);
  const [pending, start] = useTransition();

  return (
    <Card>
      <label className="flex items-center gap-4 px-5 py-4">
        <span className="flex-1">
          <span className="block text-[14.5px] font-medium">Ping me on Slack about new updates</span>
          <span className="block text-[13px] text-muted-foreground">
            {slackLinked
              ? "At most one message per update, with a count, when any share on their own, and a link to your digest."
              : "Your Slack account isn't linked yet. It links on the next update if Slack knows your work email."}
          </span>
        </span>
        <Switch
          checked={value}
          disabled={pending}
          aria-label="Slack pings about new updates"
          onCheckedChange={(v) => {
            setValue(v);
            start(async () => void (await updateDigestPingsAction(v)));
          }}
        />
      </label>
    </Card>
  );
}

interface ConnectionVM {
  id: string;
  provider: string;
  label: string;
  isDemo: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  webhookSecret: string | null;
  sources: Array<{ id: string; name: string; externalId: string; policy: string; archiveOnly: boolean; blackBox: boolean }>;
}

export function ConnectionsPanel({
  connections,
  appUrl,
  gmailConfigured,
  calendarConfigured,
  slackDmsConfigured,
  blackBoxOn,
  showcase = false,
  settingUp = [],
  ambient = null,
  ambientAvailable = false,
}: {
  connections: ConnectionVM[];
  appUrl: string;
  gmailConfigured: boolean;
  calendarConfigured: boolean;
  slackDmsConfigured: boolean;
  blackBoxOn: boolean;
  /** Demo workspace: also show the channels on the way as connected. */
  showcase?: boolean;
  /** Showcase channels this person has connected that aren't switched on yet. */
  settingUp?: string[];
  /** Diligent4 Ambient, when this person has paired a computer: each computer's latest status. */
  ambient?: { devices: AmbientDeviceView[] } | null;
  /** Whether this server offers Diligent4 Ambient at all (FLINGI_AMBIENT). */
  ambientAvailable?: boolean;
}) {
  const [pending, start] = useTransition();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasGmail = connections.some((c) => c.provider === "GMAIL" && !c.isDemo);
  const hasReadAi = connections.some((c) => c.provider === "READAI" && !c.isDemo);
  const hasSlack = connections.some((c) => c.provider === "SLACK" && !c.isDemo);
  const hasCalendar = connections.some((c) => c.provider === "GCAL" && !c.isDemo);
  const [setupKey, setSetupKey] = useState<string | null>(null);
  // The one-time pairing snippet lives here, not in the setup form: pairing re-renders the page and swaps the
  // Connect button for the Ambient row, and the token must stay on screen until it's copied.
  const [pairing, setPairing] = useState<{ token: string; appUrl: string } | null>(null);
  // Ambient pairs for real; the other showcase channels still record a request.
  const requestable = SHOWCASE.filter((x) => x.key !== "ambient");
  const pair = () =>
    start(async () => {
      const res = await pairAmbientAction();
      if (!res.ok) return setError(res.error);
      setError(null);
      setSetupKey(null);
      setPairing(res.data!);
    });

  return (
    <Card>
      {connections.map((c) => (
        <div key={c.id} className="px-5 py-4">
          <div className="flex items-center gap-3">
            <SourceIcon provider={c.provider} className="size-4 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14.5px] font-medium">{c.label}</div>
              <div className="text-[12.5px] text-muted-foreground">
                {c.isDemo ? "Demo data" : c.lastError ? `Error: ${c.lastError}` : c.lastSyncedAt ? `Last update ${new Date(c.lastSyncedAt).toLocaleString()}` : "Waiting for first update"}
              </div>
            </div>
            {!c.isDemo && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => void (await disconnectAction(c.id)))}>
                Disconnect
              </Button>
            )}
          </div>
          {c.provider === "SLACK" && !c.isDemo && (
            <p className="mt-2 text-[12.5px] text-muted-foreground">
              Your one-to-one and group DMs. Stories from them always wait for your OK, even with automatic sharing on.
            </p>
          )}
          {!c.isDemo &&
            c.sources.map((s) => (
              <SourceUse key={s.id} sourceId={s.id} name={c.sources.length > 1 ? s.name : null} digest={!s.archiveOnly} blackBox={s.blackBox} blackBoxOn={blackBoxOn} />
            ))}
          {c.provider === "GCAL" && !c.isDemo && (
            <p className="mt-2 text-[12.5px] text-muted-foreground">
              Meetings you attended with people outside the company. Internal and private events, and repeating series, are skipped.
            </p>
          )}
          {c.provider === "READAI" && c.webhookSecret && (
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-secondary/70 px-3 py-2 text-[12.5px]">
              <code className="min-w-0 flex-1 truncate">{`${appUrl}/api/webhooks/readai/${c.webhookSecret}`}</code>
              <button
                type="button"
                aria-label="Copy webhook URL"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => {
                  navigator.clipboard.writeText(`${appUrl}/api/webhooks/readai/${c.webhookSecret}`);
                  setCopied(true);
                }}
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </button>
            </div>
          )}
          {c.provider === "READAI" && c.webhookSecret && !c.isDemo && (
            <ReadAiSetup webhookUrl={`${appUrl}/api/webhooks/readai/${c.webhookSecret}`} waiting={!c.lastSyncedAt} />
          )}
        </div>
      ))}
      {!showcase && ambient && (
        <AmbientRow
          devices={ambient.devices}
          pending={pending}
          onPairAnother={pair}
          onDisconnect={() =>
            start(async () => {
              const res = await unpairAmbientAction();
              if (!res.ok) return setError(res.error);
              setPairing(null);
            })
          }
        />
      )}
      {pairing && <AmbientSnippet {...pairing} onDone={() => setPairing(null)} />}
      {showcase &&
        SHOWCASE.filter((x) => ambientAvailable || x.key !== "ambient").map((x) => {
          const Icon = UPCOMING_ICONS[x.icon];
          return (
            <div key={x.key} className="px-5 py-4">
              <div className="flex items-center gap-3">
                <Icon aria-hidden className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14.5px] font-medium">{x.name}</div>
                  <div className="text-[12.5px] text-muted-foreground">{x.status}</div>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink/60">
                  <span className="size-2 rounded-full bg-lime ring-2 ring-ink/15" /> Connected
                </span>
              </div>
              <p className="mt-2 text-[12.5px] text-muted-foreground">{x.detail}</p>
            </div>
          );
        })}
      {!showcase &&
        requestable.filter((x) => settingUp.includes(x.key)).map((x) => {
          const Icon = UPCOMING_ICONS[x.icon];
          return (
            <div key={x.key} className="px-5 py-4">
              <div className="flex items-center gap-3">
                <Icon aria-hidden className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14.5px] font-medium">{x.name}</div>
                  <div className="text-[12.5px] text-muted-foreground">Setting up. We&apos;ll let you know when it&apos;s on.</div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const res = await withdrawSourceRequestAction(x.key);
                      if (!res.ok) setError(res.error);
                    })
                  }
                >
                  Cancel
                </Button>
              </div>
              <p className="mt-2 text-[12.5px] text-muted-foreground">{x.detail}</p>
            </div>
          );
        })}
      <div className="flex flex-wrap gap-2 px-5 py-4">
        {!hasGmail &&
          (gmailConfigured ? (
            <Button size="sm" variant="outline" asChild>
              <a href="/api/connect/gmail">Connect Gmail</a>
            </Button>
          ) : (
            <span className="text-[13px] text-muted-foreground">Gmail is not configured on this server.</span>
          ))}
        {!hasCalendar && calendarConfigured && (
          <Button size="sm" variant="outline" asChild>
            <a href="/api/connect/calendar">Connect Google Calendar</a>
          </Button>
        )}
        {!hasSlack && slackDmsConfigured && (
          <Button size="sm" variant="outline" asChild>
            <a href="/api/connect/slack">Connect Slack DMs</a>
          </Button>
        )}
        {!hasReadAi && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const res = await enableReadAiAction();
                if (!res.ok) setError(res.error);
              })
            }
          >
            Connect Read.ai
          </Button>
        )}
        {!showcase && ambientAvailable && !ambient && !pairing && (
          <Button size="sm" variant={setupKey === "ambient" ? "default" : "outline"} aria-expanded={setupKey === "ambient"} onClick={() => setSetupKey(setupKey === "ambient" ? null : "ambient")}>
            {SHOWCASE.find((x) => x.key === "ambient")!.connectLabel}
          </Button>
        )}
        {!showcase &&
          requestable.filter((x) => !settingUp.includes(x.key)).map((x) => (
            <Button key={x.key} size="sm" variant={setupKey === x.key ? "default" : "outline"} aria-expanded={setupKey === x.key} onClick={() => setSetupKey(setupKey === x.key ? null : x.key)}>
              {x.connectLabel}
            </Button>
          ))}
      </div>
      {setupKey === "ambient" && ambientAvailable && !ambient && <AmbientSetup pending={pending} onPair={pair} onCancel={() => setSetupKey(null)} />}
      {setupKey && setupKey !== "ambient" && (
        <ShowcaseSetup
          key={setupKey}
          source={SHOWCASE.find((x) => x.key === setupKey)!}
          onCancel={() => setSetupKey(null)}
          onDone={() => setSetupKey(null)}
        />
      )}
      {error && <p className="px-5 pb-4 text-[13px] text-destructive">{error}</p>}
    </Card>
  );
}

export interface TrackerVM {
  id: string;
  provider: "LINEAR" | "JIRA";
  label: string;
  lastSyncedAt: string | null;
  lastError: string | null;
}

const TRACKERS = {
  LINEAR: {
    name: "Linear",
    what: "Project updates, finished projects, and urgent, high-priority or important-labelled issues. Each team becomes a source in the list above, needing approval until you change it.",
    help: "Linear → Settings → Security & access → Personal API keys. A read-only key is enough.",
  },
  JIRA: {
    name: "Jira",
    what: "Finished epics, and highest/high-priority or important-labelled issues as they're done or opened. Each project becomes a source in the list above, needing approval until you change it.",
    help: "id.atlassian.com → Security → API tokens. Use an account that can browse the projects you want.",
  },
} as const;

/** Administrators: connect Linear and Jira for the whole workspace. */
export function TrackersAdmin({ trackers }: { trackers: TrackerVM[] }) {
  return (
    <Card>
      {(["LINEAR", "JIRA"] as const).map((p) => (
        <TrackerRow key={p} provider={p} connection={trackers.find((t) => t.provider === p) ?? null} />
      ))}
    </Card>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the last directory read found, so "no photos" says why. */
export function directorySummary(c: DirectoryCounts) {
  if (!c.listed) return "The directory came back empty: check the Workspace's directory sharing settings";
  const found = `${count(c.photos, "photo")}${c.adminPhotos ? ` (${c.adminPhotos} from Workspace accounts)` : ""} · ${c.matched} of ${count(c.listed, "directory profile")} matched to Flingi people`;
  return c.placeholders ? `${found} · ${c.placeholders} with only Google's placeholder` : found;
}

/** Administrators: everyone's picture from the Google Workspace directory. */
export function GoogleDirectoryAdmin({ configured, status }: { configured: boolean; status: DirectoryStatus | null }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const line = !status
    ? configured
      ? "Not connected. Until it is, pictures come from Slack and from each person's sign-in."
      : "Needs the Google OAuth client (GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET) and a company account."
    : status.lastError
      ? `Error: ${status.lastError}`
      : status.lastSyncedAt && status.last
        ? `${directorySummary(status.last)} · last read ${new Date(status.lastSyncedAt).toLocaleString()}`
        : "Waiting for the first update";
  return (
    <Card>
      <div className="px-5 py-4">
        <div className="flex items-center gap-3">
          <Contact aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14.5px] font-medium">{status ? `Google directory (${status.email})` : "Google directory"}</div>
            <div className="text-[12.5px] text-muted-foreground">{line}</div>
          </div>
          {status ? (
            <>
              {status.lastError && configured && (
                <Button size="sm" variant="ghost" asChild>
                  <a href="/api/connect/google-directory">Reconnect</a>
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const res = await readGoogleDirectoryNowAction();
                    setError(res.ok ? null : res.error);
                  })
                }
              >
                {pending ? "Reading…" : "Read now"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const res = await disconnectGoogleDirectoryAction();
                    setError(res.ok ? null : res.error);
                  })
                }
              >
                Disconnect
              </Button>
            </>
          ) : (
            configured && (
              <Button size="sm" variant="outline" asChild>
                <a href="/api/connect/google-directory">Connect</a>
              </Button>
            )
          )}
        </div>
        <p className="mt-2 text-[12.5px] text-muted-foreground">
          Reads each person&apos;s email addresses and photo from your company directory, with your Google account, at every update. Only real photos are used, never Google&apos;s grey placeholder, and nobody is added.
        </p>
        {status?.last?.missing?.length ? (
          <div className="mt-2 text-[12.5px] text-muted-foreground">
            <p>No photo from Google for:</p>
            <ul className="mt-1 list-disc pl-5">
              {status.last.missing.map((m) => (
                <li key={m.email}>
                  {m.email}
                  {m.profileEmail && m.profileEmail !== m.email ? ` (matched the profile of ${m.profileEmail})` : ""}:{" "}
                  {m.noAdminPhoto
                    ? "no photo on their Workspace account"
                    : m.reason === "placeholder"
                      ? "only Google's placeholder"
                      : "Google's directory sent no photo"}
                </li>
              ))}
            </ul>
            {!status.adminPhotos && (
              <p className="mt-1">
                <a href="/api/connect/google-directory" className="underline">
                  Reconnect
                </a>{" "}
                to also read photos from Workspace accounts (needs the Admin SDK API enabled).
              </p>
            )}
          </div>
        ) : null}
        {status?.last?.adminError && <p className="mt-2 text-[12.5px] text-destructive">Workspace photos: {status.last.adminError}</p>}
        {error && <p className="mt-2 text-[12.5px] text-destructive">{error}</p>}
      </div>
    </Card>
  );
}

function TrackerRow({ provider, connection }: { provider: "LINEAR" | "JIRA"; connection: TrackerVM | null }) {
  const t = TRACKERS[provider];
  const [editing, setEditing] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [form, setForm] = useState({ key: "", site: "", email: "", token: "" });
  const open = !connection || editing;
  const ready = provider === "LINEAR" ? form.key.trim().length > 0 : form.site.trim() && form.email.trim() && form.token.trim();

  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-3">
        <SourceIcon provider={provider} className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-medium">{connection?.label ?? t.name}</div>
          <div className="text-[12.5px] text-muted-foreground">
            {!connection ? "Not connected" : connection.lastError ? `Error: ${connection.lastError}` : connection.lastSyncedAt ? `Last update ${new Date(connection.lastSyncedAt).toLocaleString()}` : "Waiting for first update"}
          </div>
        </div>
        {connection && !editing && (
          <>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(true)}>
              New key
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => void (await disconnectAction(connection.id)))}>
              Disconnect
            </Button>
          </>
        )}
      </div>
      <p className="mt-2 text-[12.5px] text-muted-foreground">{t.what}</p>
      {open && (
        <form
          className="mt-3 flex flex-wrap items-center gap-2 text-[13px]"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = provider === "LINEAR" ? await connectLinearAction(form.key) : await connectJiraAction({ site: form.site, email: form.email, token: form.token });
              if (!res.ok) return setError(res.error);
              setError(null);
              setEditing(false);
              setForm({ key: "", site: "", email: "", token: "" });
              const { found, added, readAll } = res.data!;
              const unit = provider === "LINEAR" ? "team" : "project";
              setNote(
                `Found ${found} ${unit}${found === 1 ? "" : "s"}${added ? `, added ${added}` : ""}.${added && !readAll ? ` They're off for now: switch on the ones to read.` : ""} Every post from them waits for approval until you change it.`,
              );
            });
          }}
        >
          {provider === "LINEAR" ? (
            <input
              type="password"
              autoComplete="off"
              value={form.key}
              onChange={(e) => setForm({ ...form, key: e.target.value })}
              placeholder="Linear API key (lin_api_…)"
              aria-label="Linear API key"
              className="min-w-48 flex-1 rounded-md border bg-background px-2 py-1.5"
            />
          ) : (
            <>
              <input value={form.site} onChange={(e) => setForm({ ...form, site: e.target.value })} placeholder="acme.atlassian.net" aria-label="Jira site" className="min-w-40 flex-1 rounded-md border bg-background px-2 py-1.5" />
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Account email" aria-label="Jira account email" className="min-w-40 flex-1 rounded-md border bg-background px-2 py-1.5" />
              <input
                type="password"
                autoComplete="off"
                value={form.token}
                onChange={(e) => setForm({ ...form, token: e.target.value })}
                placeholder="API token"
                aria-label="Jira API token"
                className="min-w-40 flex-1 rounded-md border bg-background px-2 py-1.5"
              />
            </>
          )}
          <Button size="sm" type="submit" disabled={pending || !ready}>
            {pending ? "Checking…" : connection ? "Save" : `Connect ${t.name}`}
          </Button>
          {editing && (
            <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          )}
          <p className="w-full text-[12px] text-muted-foreground">{t.help}</p>
        </form>
      )}
      {note && <p className="mt-2 text-[13px]">{note}</p>}
      {error && <p className="mt-2 text-[13px] text-destructive">{error}</p>}
    </div>
  );
}

/**
 * What one of your connections feeds: your digest (stories drafted for you to share), your Black Box
 * (raw copies in your vault), both, or neither (paused).
 */
function SourceUse({ sourceId, name, digest: digest0, blackBox: blackBox0, blackBoxOn }: { sourceId: string; name: string | null; digest: boolean; blackBox: boolean; blackBoxOn: boolean }) {
  const [use, setUse] = useState({ digest: digest0, blackBox: blackBox0 });
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const change = (next: typeof use) => {
    const before = use;
    setUse(next);
    start(async () => {
      const res = await setMySourceUseAction(sourceId, next);
      if (!res.ok) {
        setUse(before);
        setError(res.error);
      } else setError(null);
    });
  };
  // With no vault, the Black Box switch has nothing to send to: digest alone decides whether it's read.
  const paused = !use.digest && !(use.blackBox && blackBoxOn);
  const rows = [
    { key: "digest" as const, label: "Digest", hint: "Drafts stories for you to review and share", disabled: false },
    { key: "blackBox" as const, label: "Black Box", hint: blackBoxOn ? "Keeps a raw copy in your vault" : "Your Black Box is off", disabled: !blackBoxOn },
  ];
  return (
    <div className="mt-3">
      {name && <div className="mb-1 text-[12.5px] font-medium">{name}</div>}
      <div className="grid gap-2 sm:grid-cols-2">
        {rows.map((r) => (
          // A div, not a label: a label around the switch would pass the click on and toggle it twice.
          <div key={r.key} className={cn("flex items-center gap-3 rounded-[0_18px_18px_0] border-2 px-3 py-2", use[r.key] && !r.disabled ? "border-ink" : "border-ink/15", r.disabled && "opacity-60")}>
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-semibold">{r.label}</span>
              <span className="block text-[12px] leading-snug text-muted-foreground">{r.hint}</span>
            </span>
            <Switch
              checked={use[r.key] && !r.disabled}
              disabled={pending || r.disabled}
              aria-label={`${r.label} from ${name ?? "this connection"}`}
              onCheckedChange={(v) => change({ ...use, [r.key]: v })}
            />
          </div>
        ))}
      </div>
      {paused && <p className="mt-1.5 text-[12.5px] font-medium text-ink/70">Paused: nothing from it is read.</p>}
      {error && <p className="mt-1 text-[12.5px] text-destructive">{error}</p>}
    </div>
  );
}

/** The short setup step behind a showcase channel's Connect button. */
function ShowcaseSetup({ source, onCancel, onDone }: { source: (typeof SHOWCASE)[number]; onCancel: () => void; onDone: () => void }) {
  const [choice, setChoice] = useState(source.setup.choices?.[0] ?? "");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const Icon = UPCOMING_ICONS[source.icon];
  return (
    <form
      className="mx-5 mb-4 rounded-[0_22px_22px_0] border-2 border-ink bg-background p-4 pr-6"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await requestSourceAction(source.key, choice || undefined);
          if (!res.ok) return setError(res.error);
          onDone();
        });
      }}
    >
      <div className="flex items-center gap-2.5">
        <span className="inline-flex size-8 items-center justify-center rounded-full bg-lime">
          <Icon aria-hidden className="size-4" />
        </span>
        <span className="text-[15px] font-semibold">{source.name}</span>
      </div>
      <p className="mt-2 text-[13.5px] leading-snug text-ink/70">{source.setup.intro}</p>
      {source.setup.choices && (
        <fieldset className="mt-3">
          <legend className="eyebrow mb-1.5 text-[10px] text-ink/50">{source.setup.choiceLabel}</legend>
          <div className="flex flex-wrap gap-2">
            {source.setup.choices.map((c) => (
              <label key={c} className={`cursor-pointer rounded-full border-2 px-3 py-1 text-[13px] font-medium ${choice === c ? "border-ink bg-ink text-sheet" : "border-ink/20 hover:border-ink/50"}`}>
                <input type="radio" name={`${source.key}-choice`} value={c} checked={choice === c} onChange={() => setChoice(c)} className="sr-only" />
                {c}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="mt-4 flex gap-2">
        <Button size="sm" type="submit" disabled={pending}>
          {pending ? "Connecting…" : source.setup.cta}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
          Not now
        </Button>
      </div>
      {error && <p className="mt-2 text-[13px] text-destructive">{error}</p>}
    </form>
  );
}

/** Diligent4 Ambient among your connections: each paired computer and how its Black Box sweep is doing. */
function AmbientRow({ devices, pending, onPairAnother, onDisconnect }: { devices: AmbientDeviceView[]; pending: boolean; onPairAnother: () => void; onDisconnect: () => void }) {
  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-3">
        <Monitor aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14.5px] font-medium">Diligent4 Ambient</div>
          {devices.length === 0 && <div className="text-[12.5px] text-muted-foreground">Paired. Waiting for your computer to check in.</div>}
        </div>
        <Button size="sm" variant="ghost" disabled={pending} onClick={onPairAnother}>
          Pair another computer
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={onDisconnect}>
          Disconnect
        </Button>
      </div>
      {devices.length > 0 && (
        <ul className="mt-2 space-y-1.5 pl-7">
          {devices.map((d) => (
            <li key={d.id} className="text-[12.5px]">
              <div className="flex items-baseline gap-2">
                <span className={cn("size-2 shrink-0 translate-y-[-1px] rounded-full ring-2 ring-ink/15", d.status.tone === "good" ? "bg-lime" : "bg-tangerine")} />
                <span className="font-medium">{d.name}</span>
                <span className={cn("min-w-0", d.status.tone === "good" ? "text-muted-foreground" : "font-medium text-ink")}>{d.status.line}</span>
              </div>
              {d.status.problem && <div className="pl-4 text-ink/75">{d.status.problem}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The step behind "Connect Diligent4 Ambient". */
function AmbientSetup({ pending, onPair, onCancel }: { pending: boolean; onPair: () => void; onCancel: () => void }) {
  const source = SHOWCASE.find((x) => x.key === "ambient")!;
  return (
    <div className="mx-5 mb-4 rounded-[0_22px_22px_0] border-2 border-ink bg-background p-4 pr-6">
      <div className="flex items-center gap-2.5">
        <span className="inline-flex size-8 items-center justify-center rounded-full bg-lime">
          <Monitor aria-hidden className="size-4" />
        </span>
        <span className="text-[15px] font-semibold">{source.name}</span>
      </div>
      <p className="mt-2 text-[13.5px] leading-snug text-ink/70">{source.setup.intro}</p>
      <div className="mt-4 flex gap-2">
        <Button size="sm" disabled={pending} onClick={onPair}>
          {pending ? "Pairing…" : source.setup.cta}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
          Not now
        </Button>
      </div>
    </div>
  );
}

/** The pairing token, shown once, as the lines to add to the computer's Black Box config. */
function AmbientSnippet({ token, appUrl, onDone }: { token: string; appUrl: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const snippet = `[ambient]\nflingi_url = "${appUrl}"\nflingi_token = "${token}"`;
  return (
    <div className="mx-5 mb-4 rounded-[0_22px_22px_0] border-2 border-ink bg-background p-4 pr-6">
      <p className="text-[13.5px] font-semibold">Put this in ~/.config/blackbox/blackbox.toml on that computer.</p>
      <div className="mt-2 flex items-start gap-2 rounded-lg bg-secondary/70 px-3 py-2 text-[12.5px]">
        <pre className="min-w-0 flex-1 overflow-x-auto font-mono whitespace-pre">{snippet}</pre>
        <button
          type="button"
          aria-label="Copy the config lines"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => {
            navigator.clipboard.writeText(snippet);
            setCopied(true);
          }}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <p className="mt-2 text-[12.5px] text-muted-foreground">The token is shown only this once.</p>
      <Button size="sm" className="mt-3" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

const UPCOMING_ICONS: Record<UpcomingSource["icon"], typeof Monitor> = {
  Monitor,
  Phone,
  Mic,
  MessageCircle,
  Mail,
  Video,
  MessagesSquare,
  FileText,
  FolderOpen,
  LifeBuoy,
  Handshake,
  Siren,
  PenTool,
  ListChecks,
  Forward,
};

/** Channels on the way, folded away under the connections. Asking for one tells us what to build next. */
export function UpcomingSources({ requested, hide = [] }: { requested: string[]; hide?: string[] }) {
  const [asked, setAsked] = useState(new Set(requested));
  const [pending, start] = useTransition();
  const groups = [
    { title: "For you", scope: "personal" as const },
    { title: "For the whole company", scope: "company" as const },
  ];
  return (
    <details className="group d-card mt-4 border-[3px] border-ink/15 bg-sheet pr-6">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-semibold">More sources</span>
          <span className="block text-[12.5px] text-muted-foreground">
            {UPCOMING_SOURCES.length - hide.length} more channels{hide.length ? "" : ", from Diligent4 Ambient to phone calls and WhatsApp"}. Tell us which you want first.
          </span>
        </span>
        <ChevronDown aria-hidden className="size-5 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      {groups.map((g) => (
        <div key={g.scope} className="border-t-[3px] border-ink/10 px-5 py-4">
          <h3 className="eyebrow mb-3 text-[10px] text-ink/50">{g.title}</h3>
          <ul className="grid gap-3 sm:grid-cols-2">
            {UPCOMING_SOURCES.filter((s) => s.scope === g.scope && !hide.includes(s.key)).map((s) => {
              const Icon = UPCOMING_ICONS[s.icon];
              const mine = asked.has(s.key);
              return (
                <li key={s.key} className="flex min-w-0 gap-3 rounded-[0_22px_22px_0] border-2 border-ink/10 p-3 pr-5">
                  <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-ink/6">
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[14px] font-semibold">{s.name}</span>
                    </div>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">{s.what}</p>
                    <button
                      type="button"
                      disabled={mine || pending}
                      onClick={() =>
                        start(async () => {
                          const res = await requestSourceAction(s.key);
                          if (res.ok) setAsked((a) => new Set(a).add(s.key));
                        })
                      }
                      className="press mt-2 inline-flex h-8 items-center gap-1 rounded-full border-2 border-ink px-3 text-[12.5px] font-semibold disabled:border-ink/20 disabled:text-ink/55"
                    >
                      {mine ? (
                        <>
                          <Check className="size-3.5" /> You asked for this
                        </>
                      ) : (
                        "I want this"
                      )}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </details>
  );
}

interface SourceVM {
  id: string;
  provider: string;
  name: string;
  policy: string;
  enabled: boolean;
  archiveOnly: boolean;
  visibility: string;
  isDemo: boolean;
  lastError: string | null;
}

export function SourcesAdmin({ sources, status }: { sources: SourceVM[]; status: Record<string, { configured: boolean; requirements: string[] }> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ provider: "GITHUB" as "GITHUB" | "SLACK" | "HUBSPOT", externalId: "", name: "", visibility: "COMPANY" as "PUBLIC" | "COMPANY" | "RESTRICTED" });

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const res = await fn();
      setError(res.ok ? null : (res.error ?? "Failed"));
    });

  return (
    <Card>
      {sources.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
          <SourceIcon provider={s.provider} className="size-4 shrink-0 text-muted-foreground" />
          {/* Phones: the name gets the whole line and the controls drop below it, so long repository names stay readable. */}
          <div className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] sm:basis-0">
            <div className="text-[14px] font-medium [overflow-wrap:anywhere]">
              {s.name} {s.isDemo && <span className="ml-1 rounded bg-secondary px-1.5 py-px text-[10px] font-medium text-muted-foreground uppercase">Demo</span>}
            </div>
            <div className="text-[12px] text-muted-foreground">
              {s.visibility.toLowerCase()} {s.lastError ? `· error: ${s.lastError}` : !status[s.provider]?.configured && !s.isDemo ? "· credentials missing" : ""}
            </div>
          </div>
          <div className="flex w-full items-center gap-3 pl-7 sm:w-auto sm:pl-0">
            <select
              value={s.archiveOnly ? "ARCHIVE_ONLY" : s.policy}
              disabled={pending}
              onChange={(e) => run(() => updateSourceAction(s.id, e.target.value, s.enabled))}
              className="min-w-0 flex-1 rounded-lg border-2 border-ink bg-background px-2 py-1 text-[13px] font-semibold sm:flex-none"
              aria-label={`Publishing policy for ${s.name}`}
            >
              {Object.entries(POLICY_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <Switch checked={s.enabled} disabled={pending} aria-label={`Read ${s.name}`} onCheckedChange={(v) => run(() => updateSourceAction(s.id, s.archiveOnly ? "ARCHIVE_ONLY" : s.policy, v))} />
          </div>
        </div>
      ))}
      <form
        className="flex flex-wrap items-center gap-2 px-5 py-4 text-[13px]"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const res = await addSourceAction(form);
            if (res.ok) setForm({ ...form, externalId: "", name: "" });
            return res;
          });
        }}
      >
        <select value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as typeof form.provider })} className="rounded-md border bg-background px-2 py-1.5">
          <option value="GITHUB">GitHub repository</option>
          <option value="SLACK">Slack public channel</option>
          <option value="HUBSPOT">HubSpot pipeline</option>
        </select>
        <input
          value={form.externalId}
          onChange={(e) => setForm({ ...form, externalId: e.target.value })}
          placeholder={form.provider === "GITHUB" ? "owner/repo" : form.provider === "SLACK" ? "Channel ID (C0123...)" : "Pipeline ID or all"}
          className="min-w-40 flex-1 rounded-md border bg-background px-2 py-1.5"
        />
        {form.provider === "SLACK" && (
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="#channel-name" className="w-36 rounded-md border bg-background px-2 py-1.5" />
        )}
        {form.provider === "GITHUB" && (
          <select value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as typeof form.visibility })} className="rounded-md border bg-background px-2 py-1.5">
            <option value="COMPANY">Company-internal repository</option>
            <option value="PUBLIC">Public repository</option>
          </select>
        )}
        <Button size="sm" type="submit" disabled={pending || !form.externalId.trim()}>
          Add source
        </Button>
      </form>
      {error && <p className="px-5 pb-4 text-[13px] text-destructive">{error}</p>}
    </Card>
  );
}

const TONE_OPTIONS = [
  { id: "straight", label: "Straight", hint: "Just the facts" },
  { id: "light", label: "Light", hint: "Warm, a little wry" },
  { id: "playful", label: "Playful", hint: "Fun to read, facts first" },
] as const;

export function VoiceForm({ tone, lore }: { tone: string; lore: string[] }) {
  const [current, setCurrent] = useState(tone);
  const [text, setText] = useState(lore.join("\n"));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <Card>
      <div className="px-5 py-4">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Tone">
          {TONE_OPTIONS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={current === t.id}
              onClick={() => {
                setCurrent(t.id);
                setSaved(false);
              }}
              className={
                "d-shape inline-flex flex-col items-start border-2 py-1.5 pr-5 pl-3 text-left transition-colors " +
                (current === t.id ? "border-ink bg-ink text-sheet" : "border-ink/30 text-ink hover:border-ink")
              }
            >
              <span className="text-[15px] font-medium">{t.label}</span>
              <span className="eyebrow text-[10px] opacity-70">{t.hint}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="px-5 py-4">
        <label className="block">
          <span className="eyebrow mb-1.5 block text-ink/55">Inside jokes and lore, one per line</span>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSaved(false);
            }}
            rows={8}
            disabled={current === "straight"}
            placeholder="The product was once called Flingoos, believed to be a royal beast, half duck, half monkey."
            className="w-full resize-y border-0 border-b-[3px] border-ink/20 bg-transparent px-0 py-1 text-[15.5px] leading-snug outline-none focus:border-indigo disabled:opacity-40"
          />
        </label>
        <p className="mt-2 text-[13.5px] text-ink/55">
          Used sparingly: at most one light touch per post, only when the person is in the story, never in sensitive posts, and never presented as something that happened.
        </p>
        <div className="mt-3 flex items-center gap-3">
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const res = await updateVoiceAction(current, text);
                if (res.ok) {
                  setSaved(true);
                  setError(null);
                } else setError(res.error ?? "Couldn't save");
              })
            }
          >
            Save voice
          </Button>
          {saved && <span className="eyebrow text-ink/55">Saved</span>}
          {error && <span className="text-[13px] text-destructive">{error}</span>}
        </div>
      </div>
    </Card>
  );
}

const DETAIL_OPTIONS = [
  { id: "light", label: "Big picture", hint: "No names or specifics" },
  { id: "balanced", label: "Balanced", hint: "Companies, not people" },
  { id: "full", label: "Detailed", hint: "Names and dates are fine" },
] as const;

/**
 * Rules for stories. Personal (with a detail level for private sources) or,
 * for administrators, company-wide.
 */
export function StoryRulesForm({ scope, detail, rules }: { scope: "personal" | "company"; detail?: string; rules: string[] }) {
  const [level, setLevel] = useState(detail ?? "balanced");
  const [text, setText] = useState(rules.join("\n"));
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const touch = () => {
    setStatus(null);
    setError(null);
  };

  return (
    <Card>
      {scope === "personal" && (
        <div className="px-5 py-4">
          <span className="eyebrow mb-1.5 block text-ink/55">Detail from your mail, meetings and CRM</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Detail level">
            {DETAIL_OPTIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                role="radio"
                aria-checked={level === d.id}
                onClick={() => {
                  setLevel(d.id);
                  touch();
                }}
                className={
                  "d-shape inline-flex flex-col items-start border-2 py-1.5 pr-5 pl-3 text-left transition-colors " +
                  (level === d.id ? "border-ink bg-ink text-sheet" : "border-ink/30 text-ink hover:border-ink")
                }
              >
                <span className="text-[15px] font-medium">{d.label}</span>
                <span className="eyebrow text-[10px] opacity-70">{d.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="px-5 py-4">
        <label className="block">
          <span className="eyebrow mb-1.5 block text-ink/55">{scope === "personal" ? "Your rules, one per line" : "Company rules, one per line"}</span>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              touch();
            }}
            rows={5}
            placeholder={scope === "personal" ? "Never mention Acme Ventures\nDon't name customers before they've signed" : "Never mention Acme Ventures\nCall the product Flingi, never Pulse"}
            className="w-full resize-y border-0 border-b-[3px] border-ink/20 bg-transparent px-0 py-1 text-[15.5px] leading-snug outline-none focus:border-indigo"
          />
        </label>
        <p className="mt-2 text-[13.5px] text-ink/55">
          {scope === "personal"
            ? "Applied to every story about your work. A rule like “Never mention X” is also checked after writing: a story that still mentions X waits for your OK."
            : "Applied to every story, for everyone. A rule like “Never mention X” is also checked after writing: a story that still mentions X waits for approval."}
        </p>
        <div className="mt-3 flex items-center gap-3">
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const res = scope === "personal" ? await updateMyStoryRulesAction(level, text) : await updateCompanyRulesAction(text);
                if (res.ok) {
                  const held = res.data?.held ?? 0;
                  setStatus(held ? `Saved. ${held} waiting ${held === 1 ? "draft breaks" : "drafts break"} a rule and now ${held === 1 ? "needs" : "need"} approval.` : "Saved");
                } else setError(res.error ?? "Couldn't save");
              })
            }
          >
            Save rules
          </Button>
          {status && <span className="eyebrow text-ink/55">{status}</span>}
          {error && <span className="text-[13px] text-destructive">{error}</span>}
        </div>
      </div>
    </Card>
  );
}

export interface GithubPersonVM {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  avatarHue: number;
  logins: string[];
}

/**
 * Administrators: which GitHub username belongs to whom, for everyone who has
 * joined. Linking credits the person with their pull requests, so stories show
 * them as the author instead of the repository.
 */
export function GithubPeopleAdmin({ people, unlinked }: { people: GithubPersonVM[]; unlinked: Array<{ login: string; count: number }> }) {
  const [pending, start] = useTransition();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const link = (userId: string, login: string) =>
    start(async () => {
      if (!login.trim()) return;
      const res = await linkGithubLoginAction(login, userId);
      if (!res.ok) return setMessage({ ok: false, text: res.error ?? "Failed" });
      if (!res.data) return;
      setDrafts((d) => ({ ...d, [userId]: "" }));
      const { login: linked, stories } = res.data;
      setMessage({ ok: true, text: `Linked @${linked}.${stories > 0 ? ` ${stories} ${stories === 1 ? "story is" : "stories are"} now credited to them.` : ""}` });
    });
  const unlink = (login: string) =>
    start(async () => {
      const res = await unlinkGithubLoginAction(login);
      setMessage(res.ok ? { ok: true, text: `Unlinked @${login}.` } : { ok: false, text: res.error ?? "Failed" });
    });

  return (
    <Card>
      {unlinked.length > 0 && (
        <div className="px-5 py-3 text-[13px] text-ink/70">
          <span className="font-semibold text-ink">Not linked yet:</span>{" "}
          {unlinked.slice(0, 12).map((u, i) => (
            <span key={u.login}>
              {i > 0 && ", "}
              <span className="font-mono">@{u.login}</span> <span className="text-ink/45">({u.count})</span>
            </span>
          ))}
          {unlinked.length > 12 && <span className="text-ink/45"> and {unlinked.length - 12} more</span>}
          <span className="block text-[12px] text-ink/50">Their work shows under the repository name until they&apos;re linked to someone.</span>
        </div>
      )}
      <datalist id="github-unlinked">
        {unlinked.map((u) => (
          <option key={u.login} value={u.login} />
        ))}
      </datalist>
      {people.length === 0 && <div className="px-5 py-4 text-[14px] text-ink/60">Nobody has joined yet.</div>}
      {people.map((p) => (
        <div key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
          <Avatar person={p} size={28} />
          <div className="min-w-0 flex-1 basis-[calc(100%-2.5rem)] sm:basis-0">
            <div className="truncate text-[14px] font-medium">{p.name}</div>
            <div className="truncate text-[12px] text-muted-foreground">{p.email}</div>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 pl-10 sm:w-auto sm:pl-0">
            {p.logins.map((login) => (
              <span key={login} className="d-shape inline-flex items-center gap-1 bg-ink py-0.5 pr-2 pl-2 font-mono text-[12.5px] text-sheet">
                @{login}
                <button type="button" disabled={pending} onClick={() => unlink(login)} aria-label={`Unlink @${login} from ${p.name}`} className="opacity-70 hover:opacity-100">
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
            <form
              className="flex min-w-0 items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                link(p.id, drafts[p.id] ?? "");
              }}
            >
              <input
                list="github-unlinked"
                value={drafts[p.id] ?? ""}
                onChange={(e) => setDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                placeholder={p.logins.length ? "Another username" : "GitHub username"}
                aria-label={`GitHub username for ${p.name}`}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="w-40 min-w-0 rounded-md border bg-background px-2 py-1 font-mono text-[13px]"
              />
              <Button type="submit" size="sm" variant="outline" disabled={pending || !(drafts[p.id] ?? "").trim()}>
                Link
              </Button>
            </form>
          </div>
        </div>
      ))}
      {message && <div className={message.ok ? "px-5 py-3 text-[13px] text-ink/70" : "px-5 py-3 text-[13px] text-destructive"}>{message.text}</div>}
    </Card>
  );
}

interface BlackBoxVM {
  enabled: boolean;
  endpoint: string;
  hasToken: boolean;
  /** Host of the company vault, when there is one. Never its token. */
  companyVault: string | null;
  /** Whether the saved settings point at a vault that can receive records (their own, or the company vault). */
  hasVault: boolean;
  includeTeam: boolean;
  excluded: string[];
  providers: string[];
  deliveredCount: number;
  lastDeliveredAt: string | null;
  lastError: string | null;
  pending: number;
  rejected: number;
  meId: string;
  roster: RosterEntry[];
  /** An administrator, or someone an administrator has added. Others can only switch theirs off. */
  allowed: boolean;
  /** Everyone, with who may keep a Black Box. Only passed to administrators. */
  access: AccessEntry[] | null;
  isAdmin?: boolean;
  /** The latest "fill in the last N days", if any. */
  backfill?: BackfillVM | null;
}

type BackfillVM = NonNullable<Awaited<ReturnType<typeof backfillStatus>>>;

type AccessEntry = Awaited<ReturnType<typeof blackBoxAccessList>>[number];

const NOT_ON_LIST = "Black Box is limited to people an administrator has added during this trial. Ask an administrator to add you.";

const providerLabel = (p: string) => PROVIDERS.find((x) => x.id === p)?.label ?? p.charAt(0) + p.slice(1).toLowerCase();

/** BlackBox's own palette (from its mark), kept to this section so it reads as a separate, sealed thing. */
const BB_VARS = {
  "--bb-ground": "#121418",
  "--bb-main": "#8F99A6",
  "--bb-second": "#F7F8FA",
  "--bb-accent": "#84D8E4",
} as React.CSSProperties;

const bbSwitch =
  "border-[var(--bb-main)] data-[state=checked]:border-[var(--bb-accent)] data-[state=checked]:bg-[var(--bb-accent)] data-[state=unchecked]:bg-white/5";

/*
 * The BlackBox mark, after the film: a cube standing on its tip, seen a little from above, in mild perspective.
 * At rest it is sealed (three dark planes). Every so often its sides clear to smoked glass, it spins three turns
 * (gathering speed, fastest in the middle, stopping dead in the pose it started from), and the sides close again.
 */
const CUBE = (() => {
  const V: number[][] = [];
  for (let i = 0; i < 8; i++) V.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
  const F = [[1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4], [4, 5, 7, 6], [0, 2, 3, 1]];
  const N = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const E: { a: number; b: number; f: number[] }[] = [];
  for (let a = 0; a < 8; a++)
    for (let b = a + 1; b < 8; b++) {
      const x = a ^ b;
      if (x === 1 || x === 2 || x === 4) E.push({ a, b, f: F.flatMap((q, i) => (q.includes(a) && q.includes(b) ? [i] : [])) });
    }
  return { V, F, N, E };
})();
const CUBE_REST = -Math.PI / 3 - 0.39;
/** When the first spin starts after the card opens, and how long it rests between spins (a random wait in [REST_MS, REST_MS + REST_JITTER_MS]). */
const FIRST_SPIN_MS = 1500;
const REST_MS = 4500;
const REST_JITTER_MS = 3500;
const CUBE_TURNS = 6 * Math.PI;
const LIGHT = [-0.45, 0.75, 0.48];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const eio = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/** Where everything sits for one rotation `a` and one clearness `g` (0 sealed, 1 glass). */
function cubeFrame(a: number, g: number) {
  const R2 = Math.SQRT2, R3 = Math.sqrt(3), R6 = Math.sqrt(6), cp = Math.cos(0.5), sp = Math.sin(0.5);
  const ca = Math.cos(a), sa = Math.sin(a), s = 22, D = 10;
  const view = (v: number[]) => {
    const x1 = (v[0] - v[1]) / R2, y1 = (v[0] + v[1] + v[2]) / R3, z1 = (v[0] + v[1] - 2 * v[2]) / R6;
    const x2 = x1 * ca + z1 * sa, z2 = -x1 * sa + z1 * ca;
    return [x2, y1 * cp - z2 * sp, y1 * sp + z2 * cp];
  };
  const pts = CUBE.V.map((v) => {
    const p = view(v), f = D / (D - p[2]);
    return [50 + s * p[0] * f, 52 - s * p[1] * f];
  });
  const nv = CUBE.N.map(view);
  const front = nv.map((n) => n[2] > 0.005);
  const faces = CUBE.F.map((q, i) => {
    const lum = clamp01(nv[i][0] * LIGHT[0] + nv[i][1] * LIGHT[1] + nv[i][2] * LIGHT[2]);
    const edgeOn = 0.1 * clamp01((nv[i][2] - 0.005) / 0.245);
    return {
      show: front[i],
      points: q.map((j) => pts[j].map((c) => c.toFixed(1)).join(",")).join(" "),
      fill: `color-mix(in srgb, var(--bb-main) ${lerp(3 + 13 * lum, 10, g).toFixed(1)}%, color-mix(in srgb, var(--bb-ground) 45%, #000))`,
      opacity: lerp(1, edgeOn, g).toFixed(3),
    };
  });
  const edges = CUBE.E.map((e) => ({ front: front[e.f[0]] || front[e.f[1]], A: pts[e.a], B: pts[e.b] }));
  return { faces, edges };
}

function SealedCube({ size = 44 }: { size?: number }) {
  const svg = useRef<SVGSVGElement>(null);
  // Spins only while its drawer is open; opening it again starts the countdown to the first spin over.
  const visible = useDrawerOpen();
  const rest = cubeFrame(CUBE_REST, 0);
  const silver = "color-mix(in srgb, var(--bb-main) 42%, var(--bb-second))";
  const behind = "color-mix(in srgb, var(--bb-main) 30%, var(--bb-ground))";

  useEffect(() => {
    const el = svg.current;
    if (!el || !visible || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const faces = Array.from(el.querySelectorAll<SVGPolygonElement>("[data-face]"));
    const back = Array.from(el.querySelectorAll<SVGLineElement>("[data-back]"));
    const fore = Array.from(el.querySelectorAll<SVGLineElement>("[data-fore]"));
    const draw = (a: number, g: number) => {
      const f = cubeFrame(a, g);
      f.faces.forEach((x, i) => {
        faces[i].style.display = x.show ? "" : "none";
        faces[i].setAttribute("points", x.points);
        faces[i].style.fill = x.fill;
        faces[i].style.fillOpacity = x.opacity;
      });
      f.edges.forEach((e, i) => {
        for (const [line, on] of [[back[i], !e.front], [fore[i], e.front]] as const) {
          line.style.display = on ? "" : "none";
          line.setAttribute("x1", e.A[0].toFixed(1));
          line.setAttribute("y1", e.A[1].toFixed(1));
          line.setAttribute("x2", e.B[0].toFixed(1));
          line.setAttribute("y2", e.B[1].toFixed(1));
        }
      });
    };
    // One spin, on the film's beats: clear, turn three times, stop dead, seal. About five seconds.
    const DUR = 4.9;
    const pose = (t: number) => {
      const u = Math.pow(seg(t, 1.1, 3.9), 0.85);
      const turned = CUBE_REST - CUBE_TURNS * (1 - eio(u));
      const g = t < 3.9 ? eio(seg(t, 0.45, 1.1)) : 1 - eio(seg(t, 3.95, 4.9));
      return [turned, g] as const;
    };
    let raf = 0, timer = 0, start = 0;
    const tick = (now: number) => {
      const t = (now - start) / 1000;
      if (t >= DUR) {
        draw(CUBE_REST, 0);
        schedule(REST_MS + Math.random() * REST_JITTER_MS);
        return;
      }
      draw(...pose(t));
      raf = requestAnimationFrame(tick);
    };
    const schedule = (ms: number) => {
      timer = window.setTimeout(() => {
        if (document.hidden) return schedule(4000);
        start = performance.now();
        raf = requestAnimationFrame(tick);
      }, ms);
    };
    schedule(FIRST_SPIN_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      // Closed mid-spin: back to rest, sealed, so it opens the way it should look.
      draw(CUBE_REST, 0);
    };
  }, [visible]);

  const line = (e: (typeof rest.edges)[number], i: number, kind: "back" | "fore") => (
    <line
      key={i}
      {...{ [`data-${kind}`]: "" }}
      x1={e.A[0].toFixed(1)}
      y1={e.A[1].toFixed(1)}
      x2={e.B[0].toFixed(1)}
      y2={e.B[1].toFixed(1)}
      style={{ display: (kind === "fore") === e.front ? undefined : "none" }}
    />
  );

  return (
    <svg ref={svg} width={size} height={size} viewBox="0 0 100 100" aria-hidden className="shrink-0 overflow-visible">
      <g stroke={behind} strokeWidth={2.6} strokeLinecap="round">
        {rest.edges.map((e, i) => line(e, i, "back"))}
      </g>
      {rest.faces.map((f, i) => (
        <polygon key={i} data-face="" points={f.points} strokeLinejoin="round" style={{ display: f.show ? undefined : "none", fill: f.fill, fillOpacity: f.opacity }} />
      ))}
      <g stroke={silver} strokeWidth={3.2} strokeLinecap="round">
        {rest.edges.map((e, i) => line(e, i, "fore"))}
      </g>
    </svg>
  );
}

/** The dark BlackBox card: its mark and status, whatever is inside, then who keeps one. */
function BlackBoxShell({
  status,
  children,
  roster,
  meId,
  providers,
  access,
}: {
  status: { on: boolean; label: string };
  children: React.ReactNode;
  roster: RosterEntry[];
  meId: string;
  providers: string[];
  access: AccessEntry[] | null;
}) {
  return (
    <div style={BB_VARS} className="d-card divide-y divide-white/10 overflow-hidden border-[3px] border-ink bg-[var(--bb-ground)] pr-6 text-[var(--bb-second)]">
      <div className="flex items-center gap-4 px-5 pt-5 pb-4">
        <SealedCube />
        <div className="flex-1">
          <div className="text-[22px] leading-none font-semibold tracking-[-0.015em]">BLACKBOX</div>
          <div className="mt-1 text-[13px] text-[var(--bb-main)]">by Diligent4</div>
        </div>
        <span className="eyebrow flex items-center gap-2 text-[var(--bb-main)]">
          <span className={`size-2 rounded-full ${status.on ? "bg-[var(--bb-accent)]" : "border border-[var(--bb-main)]"}`} />
          {status.label}
        </span>
      </div>
      {children}
      <BlackBoxRoster roster={roster} meId={meId} providers={providers} />
      {access && <BlackBoxAccess people={access} meId={meId} />}
    </div>
  );
}

/** The person's own Black Box vault, and who else keeps one. During phase 0 only people on the list can set one up. */
export function BlackBoxForm(props: BlackBoxVM) {
  return props.allowed ? <BlackBoxEditor {...props} /> : <BlackBoxNotListed {...props} />;
}

/** Not on the phase-0 list: nothing to edit. If theirs is still on from before, they can switch it off. */
function BlackBoxNotListed(props: BlackBoxVM) {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const switchOff = () =>
    start(async () => {
      setError(null);
      const res = await saveBlackBoxAction({ enabled: false, endpoint: "", token: "", includeTeam: props.includeTeam, excludedProviders: props.excluded as never });
      if (res.ok) {
        const w = res.data?.withdrawn ?? 0;
        setStatus(w ? `Switched off. ${w} undelivered ${w === 1 ? "record was" : "records were"} withdrawn.` : "Switched off.");
      } else setError(res.error ?? "Couldn't switch it off");
    });

  return (
    <BlackBoxShell status={{ on: false, label: "Trial only" }} roster={props.roster} meId={props.meId} providers={props.providers} access={props.access}>
      <div className="px-5 py-4">
        <p className="text-[14.5px] font-medium">{NOT_ON_LIST}</p>
        <p className="mt-1 text-[13px] text-[var(--bb-main)]">
          {props.companyVault ? "Once you're added, you can switch it on here." : "Once you're added, you can connect your own vault here."}
        </p>
      </div>
      {props.enabled && !status && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
          <span className="min-w-[14rem] flex-1 text-[13px] text-[var(--bb-main)]">
            Your Black Box is still switched on from before. Nothing is being sent to it until an administrator adds you.
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={switchOff}
            className="border-[var(--bb-main)] bg-transparent text-[var(--bb-second)] hover:bg-white/10 hover:text-[var(--bb-second)]"
          >
            Switch it off
          </Button>
          {error && <span className="text-[13px] text-[#ff8a7a]">{error}</span>}
        </div>
      )}
      {status && <p className="eyebrow px-5 py-4 text-[var(--bb-accent)]">{status}</p>}
    </BlackBoxShell>
  );
}

function BlackBoxEditor(props: BlackBoxVM) {
  const [enabled, setEnabled] = useState(props.enabled);
  const [endpoint, setEndpoint] = useState(props.endpoint);
  const [token, setToken] = useState("");
  // With a company vault and nothing of their own saved, records go to the company vault.
  const [mode, setMode] = useState<"company" | "own">(props.companyVault && !props.endpoint && !props.hasToken ? "company" : "own");
  const company = mode === "company" && props.companyVault !== null;
  const [includeTeam, setIncludeTeam] = useState(props.includeTeam);
  const [excluded, setExcluded] = useState(new Set(props.excluded));
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const touch = () => {
    setStatus(null);
    setError(null);
  };

  const save = (next: { enabled?: boolean } = {}) =>
    start(async () => {
      touch();
      const on = next.enabled ?? enabled;
      // Switching off while the company vault is only picked here, not saved, keeps the saved vault.
      const keep = company && next.enabled === false;
      const res = await saveBlackBoxAction({
        enabled: on,
        vault: keep ? undefined : company ? "company" : "own",
        endpoint: company ? "" : endpoint,
        token: company ? "" : token,
        includeTeam,
        excludedProviders: [...excluded] as never,
      });
      if (res.ok) {
        setToken("");
        const w = res.data?.withdrawn ?? 0;
        setStatus(
          on
            ? `Saved. New records go to ${company ? "the company vault" : "your vault"} from now on.`
            : w
              ? `Off. ${w} undelivered ${w === 1 ? "record was" : "records were"} withdrawn.`
              : "Off",
        );
      } else {
        setEnabled(props.enabled);
        setError(res.error ?? "Couldn't save");
      }
    });

  const test = () =>
    start(async () => {
      touch();
      const res = await testBlackBoxAction(company ? "" : endpoint, company ? "" : token);
      if (res.ok) setStatus(`${company ? "The company vault" : "Your vault"} accepted a test record (${res.data?.evidenceId.slice(0, 12)}…).`);
      else setError(res.error ?? "Test failed");
    });

  const inputClass =
    "w-full border-0 border-b-[3px] border-white/15 bg-transparent px-0 py-1 text-[15.5px] text-[var(--bb-second)] outline-none placeholder:text-[var(--bb-main)]/60 focus:border-[var(--bb-accent)]";
  const label = "eyebrow mb-1.5 block text-[var(--bb-main)]";
  const hint = "block text-[13px] text-[var(--bb-main)]";

  return (
    <BlackBoxShell
      status={{ on: props.enabled && props.hasVault, label: props.enabled ? (props.hasVault ? "Sealed" : "No vault") : "Off" }}
      roster={props.roster}
      meId={props.meId}
      providers={props.providers}
      access={props.access}
    >

      <label className="flex items-center gap-4 px-5 py-4">
        <span className="flex-1">
          <span className="block text-[14.5px] font-medium">Keep a raw copy in my Black Box</span>
          <span className={hint}>
            Everything Flingi reads from your sources is also sent, complete and unedited, to {company ? "the company vault" : "a vault you control"}. It
            is separate from the feed: nothing in it is ever shown in Flingi, and Flingi can&apos;t read it back.
          </span>
        </span>
        <Switch
          checked={enabled}
          disabled={pending}
          className={bbSwitch}
          aria-label="Keep a raw copy in my Black Box"
          onCheckedChange={(v) => {
            setEnabled(v);
            save({ enabled: v });
          }}
        />
      </label>

      {company ? (
        <div className="px-5 py-4">
          <span className={label}>Vault</span>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="min-w-0 flex-1 text-[15.5px]">
              Company vault <span className="ml-1 font-mono text-[13px] break-all text-[var(--bb-main)]">{props.companyVault}</span>
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setMode("own");
                touch();
              }}
              className="text-[13px] text-[var(--bb-accent)] underline-offset-4 hover:underline disabled:opacity-50"
            >
              Use my own vault
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 px-5 py-4">
          <label className="block">
            <span className={label}>Vault address</span>
            <input
              value={endpoint}
              onChange={(e) => {
                setEndpoint(e.target.value);
                touch();
              }}
              placeholder="https://vault.example.com"
              inputMode="url"
              autoComplete="off"
              className={inputClass}
            />
          </label>
          <label className="block">
            <span className={label}>Ingest token {props.hasToken && "(saved; leave empty to keep it)"}</span>
            <input
              type="password"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                touch();
              }}
              placeholder={props.hasToken ? "••••••••" : "Printed by `bb init` on your vault"}
              autoComplete="off"
              className={inputClass}
            />
          </label>
          {props.companyVault && (
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setMode("company");
                touch();
              }}
              className="text-[13px] text-[var(--bb-accent)] underline-offset-4 hover:underline disabled:opacity-50"
            >
              Use the company vault
            </button>
          )}
        </div>
      )}

      <label className="flex items-center gap-4 px-5 py-3 text-[14px]">
        <span className="flex-1">
          <span className="block font-medium">Include company records I take part in</span>
          <span className={hint}>Pull requests, threads and deals where you&apos;re involved, not only your own connections.</span>
        </span>
        <Switch
          checked={includeTeam}
          disabled={pending}
          className={bbSwitch}
          aria-label="Include company records I take part in"
          onCheckedChange={(v) => {
            setIncludeTeam(v);
            touch();
          }}
        />
      </label>

      <div className="px-5 py-3">
        <span className={`${label} mb-1`}>Channels sent to the vault</span>
        {props.providers.map((p) => (
          <label key={p} className="flex items-center gap-3 py-1.5 text-[14px]">
            <SourceIcon provider={p} className="size-4 text-[var(--bb-main)]" />
            <span className="flex-1">{providerLabel(p)}</span>
            <Switch
              checked={!excluded.has(p)}
              disabled={pending}
              className={bbSwitch}
              aria-label={`Send ${providerLabel(p)} to the vault`}
              onCheckedChange={(v) => {
                const next = new Set(excluded);
                if (v) next.delete(p);
                else next.add(p);
                setExcluded(next);
                touch();
              }}
            />
          </label>
        ))}
        <p className="mt-1 text-[13px] text-[var(--bb-main)]">Channels connected later are included unless you switch them off here.</p>
      </div>

      {props.enabled && props.hasVault && <BlackBoxBackfill backfill={props.backfill ?? null} isAdmin={Boolean(props.isAdmin)} />}

      <div className="px-5 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={pending} onClick={() => save()} className="bg-[var(--bb-second)] text-[var(--bb-ground)] hover:bg-white">
            Save
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || (!company && !endpoint)}
            onClick={test}
            className="border-[var(--bb-main)] bg-transparent text-[var(--bb-second)] hover:bg-white/10 hover:text-[var(--bb-second)]"
          >
            Send a test record
          </Button>
          {status && <span className="eyebrow text-[var(--bb-accent)]">{status}</span>}
          {error && <span className="text-[13px] text-[#ff8a7a]">{error}</span>}
        </div>
        <ul className="mt-3 space-y-0.5 font-mono text-[12px] text-[var(--bb-main)]">
          <li>
            Delivered: {props.deliveredCount}
            {props.lastDeliveredAt && `, last ${new Date(props.lastDeliveredAt).toLocaleString()}`}
          </li>
          <li>Waiting: {props.pending}</li>
          {props.rejected > 0 && <li>Refused by the vault: {props.rejected}</li>}
          {props.lastError && <li className="text-[#ff8a7a]">Last problem: {props.lastError}</li>}
        </ul>
      </div>
    </BlackBoxShell>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Fill in the last N days": past days of your sources, for your vault only. Runs in the background. */
function BlackBoxBackfill({ backfill, isAdmin }: { backfill: BackfillVM | null; isAdmin: boolean }) {
  const router = useRouter();
  const [days, setDays] = useState(14);
  const [company, setCompany] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const running = backfill?.status === "running";

  // Progress is saved by the background job; look again every half minute while it runs.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 30_000);
    return () => clearInterval(t);
  }, [running, router]);

  const begin = () =>
    start(async () => {
      setError(null);
      setNote(null);
      const res = await startBackfillAction(days, company);
      if (!res.ok) return setError(res.error);
      if (!res.data!.started) setNote(res.data!.skipped.length ? `Nothing to fill in. ${skippedLine(res.data!.skipped)}` : "Nothing to fill in.");
    });
  const cancel = () =>
    start(async () => {
      const res = await cancelBackfillAction();
      if (!res.ok) setError(res.error);
    });

  const hint = "block text-[13px] text-[var(--bb-main)]";
  const status = !backfill
    ? null
    : backfill.status === "running"
      ? `Filling in: ${backfill.daysDone} of ${backfill.days} days`
      : backfill.status === "done"
        ? `Filled in ${plural(backfill.days, "day")} · ${plural(backfill.records, "record")}`
        : backfill.status === "cancelled"
          ? `Stopped after ${backfill.daysDone} of ${backfill.days} days · ${plural(backfill.records, "record")}`
          : `Stopped: ${backfill.lastError ?? "your Black Box was switched off"}`;
  return (
    <div className="px-5 py-4">
      <span className="block text-[14.5px] font-medium">Fill in past days</span>
      <span className={hint}>Your vault starts from when you switched it on. This reads your sources again for the days before, for your vault only.</span>
      {running ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="eyebrow text-[var(--bb-accent)]">{status}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={cancel}
            className="border-[var(--bb-main)] bg-transparent text-[var(--bb-second)] hover:bg-white/10 hover:text-[var(--bb-second)]"
          >
            Cancel
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
          <label className="flex items-center gap-2 text-[14px]">
            Fill in the last
            <input
              type="number"
              min={1}
              max={30}
              value={days}
              onChange={(e) => setDays(Math.min(30, Math.max(1, Number(e.target.value) || 1)))}
              aria-label="Days to fill in"
              className="w-14 border-0 border-b-[3px] border-white/15 bg-transparent px-0 py-0.5 text-center text-[15px] text-[var(--bb-second)] outline-none focus:border-[var(--bb-accent)]"
            />
            days
          </label>
          {isAdmin && (
            <label className="flex items-center gap-2 text-[14px]">
              <Switch checked={company} disabled={pending} className={bbSwitch} aria-label="Include company sources" onCheckedChange={setCompany} />
              Company sources too
            </label>
          )}
          <Button size="sm" disabled={pending} onClick={begin} className="bg-[var(--bb-second)] text-[var(--bb-ground)] hover:bg-white">
            Fill in
          </Button>
          {status && <span className="eyebrow text-[var(--bb-accent)]">{status}</span>}
        </div>
      )}
      {isAdmin && company && !running && <span className={`${hint} mt-2`}>Company sources go to everyone&apos;s vault who keeps their records, as usual.</span>}
      {backfill && (backfill.failed > 0 || backfill.truncated > 0) && (
        <span className={`${hint} mt-2`}>
          {[backfill.failed ? `${plural(backfill.failed, "read")} failed${backfill.lastError ? ` (${backfill.lastError})` : ""}` : "", backfill.truncated ? `${plural(backfill.truncated, "day")} hit a read limit` : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
      {backfill && backfill.skipped.length > 0 && <span className={`${hint} mt-2`}>{skippedLine(backfill.skipped)}</span>}
      {note && <span className={`${hint} mt-2`}>{note}</span>}
      {error && <span className="mt-2 block text-[13px] text-[#ff8a7a]">{error}</span>}
    </div>
  );
}

/** "Can't be filled in: My Read.ai meetings (it sends records as they happen)." */
function skippedLine(skipped: Array<{ name: string; reason: string }>) {
  const cant = skipped.filter((s) => s.reason.startsWith("can't be filled in"));
  const other = skipped.filter((s) => !s.reason.startsWith("can't be filled in"));
  return [
    cant.length ? `Can't be filled in: ${cant.map((s) => s.name).join(", ")} (sends records as they happen).` : "",
    other.length ? `Left out: ${other.map((s) => `${s.name} (${s.reason})`).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Who keeps a Black Box, and which of their channels feed it. Only the shape: never what a vault holds. */
function BlackBoxRoster({ roster, meId, providers }: { roster: RosterEntry[]; meId: string; providers: string[] }) {
  return (
    <div className="px-5 pt-4 pb-5">
      <span className="eyebrow block text-[var(--bb-main)]">Who keeps a Black Box · {roster.length}</span>
      <p className="mt-1 text-[13px] text-[var(--bb-main)]">
        During this trial, only people an administrator has added can keep one. This list shows only whose is on and which channels feed it, never what a vault holds.
      </p>
      {roster.length === 0 ? (
        <p className="mt-3 font-mono text-[12px] text-[var(--bb-main)]/80">Nobody has one switched on yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-white/[0.06]">
          {roster.map((r) => {
            const by = new Map(r.sources.map((s) => [s.provider, s.state]));
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                <Avatar person={r} size={28} />
                <span className="min-w-[9rem] flex-1 truncate text-[14.5px] font-medium">
                  {r.name}
                  {r.id === meId && <span className="ml-1.5 font-normal text-[var(--bb-main)]">(you)</span>}
                </span>
                <span className="flex items-center gap-1.5">
                  {providers.map((p) => (
                    <SourceDot key={p} provider={p} state={by.get(p) ?? "none"} />
                  ))}
                  <span
                    title={r.includeTeam ? "Also keeps company records they take part in" : "Own connections only"}
                    className={`eyebrow ml-1 px-1.5 py-0.5 text-[10px] ${r.includeTeam ? "text-[var(--bb-accent)] ring-1 ring-[var(--bb-accent)]/40" : "text-[var(--bb-main)]/50 ring-1 ring-white/10"}`}
                  >
                    Team
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--bb-main)]">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-[var(--bb-accent)]" /> connected, sent to vault
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full border border-[var(--bb-main)]" /> connected, held back
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-white/10" /> not connected
        </span>
      </div>
    </div>
  );
}

function SourceDot({ provider, state }: { provider: string; state: RosterSource["state"] | "none" }) {
  const text = { sending: "connected, sent to vault", held: "connected, held back", none: "not connected" }[state];
  const look = {
    sending: "bg-[var(--bb-accent)]/15 text-[var(--bb-accent)] ring-1 ring-[var(--bb-accent)]/60",
    held: "text-[var(--bb-main)] ring-1 ring-[var(--bb-main)]/50",
    none: "text-white/15",
  }[state];
  return (
    <span title={`${providerLabel(provider)}: ${text}`} aria-label={`${providerLabel(provider)}: ${text}`} role="img" className={`inline-flex size-7 items-center justify-center rounded-full ${look}`}>
      <SourceIcon provider={provider} className="size-3.5" />
    </span>
  );
}

/** Administrators only: who may keep a Black Box during the trial. Administrators always may. */
function BlackBoxAccess({ people, meId }: { people: AccessEntry[]; meId: string }) {
  const [allowed, setAllowed] = useState(() => new Map(people.map((p) => [p.id, p.allowed])));
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [, start] = useTransition();
  const count = [...allowed.values()].filter(Boolean).length;

  const set = (p: AccessEntry, v: boolean) => {
    setAllowed((m) => new Map(m).set(p.id, v));
    setBusy(p.id);
    setNote(null);
    start(async () => {
      const res = await setBlackBoxAccessAction(p.id, v);
      setBusy(null);
      if (!res.ok) {
        setAllowed((m) => new Map(m).set(p.id, !v));
        setNote({ ok: false, text: res.error ?? "Couldn't change access" });
        return;
      }
      const w = res.data?.withdrawn ?? 0;
      setNote({
        ok: true,
        text: v
          ? `${p.name} can now keep a Black Box.`
          : `${p.name} can no longer keep a Black Box.${w ? ` ${w} undelivered ${w === 1 ? "record was" : "records were"} withdrawn.` : ""} Their settings are kept.`,
      });
    });
  };

  return (
    <div className="px-5 pt-4 pb-5">
      <span className="eyebrow block text-[var(--bb-main)]">Who may keep one · {count} · admins only</span>
      <p className="mt-1 text-[13px] text-[var(--bb-main)]">
        Administrators always can. Taking access away stops anything more going to that person&apos;s vault; what&apos;s already there stays theirs.
      </p>
      <ul className="mt-3 divide-y divide-white/[0.06]">
        {people.map((p) => {
          const ok = allowed.get(p.id) ?? false;
          return (
            <li key={p.id} className="flex items-center gap-3 py-2">
              <Avatar person={p} size={26} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium">
                  {p.name}
                  {p.id === meId && <span className="ml-1.5 font-normal text-[var(--bb-main)]">(you)</span>}
                </span>
                <span className="block font-mono text-[11px] text-[var(--bb-main)]">
                  {p.isAdmin ? "Administrator" : ok ? (p.grantedAt && p.allowed ? `Added ${new Date(p.grantedAt).toLocaleDateString()}` : "Added") : "Not added"}
                  {p.on && (ok ? <span className="text-[var(--bb-accent)]"> · Black Box on</span> : " · switched on, not receiving")}
                </span>
              </span>
              {p.isAdmin ? (
                <span className="eyebrow px-1.5 py-0.5 text-[10px] text-[var(--bb-main)] ring-1 ring-white/15">Always</span>
              ) : (
                <Switch
                  checked={ok}
                  disabled={busy === p.id}
                  className={bbSwitch}
                  aria-label={`Let ${p.name} keep a Black Box`}
                  onCheckedChange={(v) => set(p, v)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {note && <p className={`mt-2 text-[13px] ${note.ok ? "text-[var(--bb-accent)]" : "text-[#ff8a7a]"}`}>{note.text}</p>}
    </div>
  );
}
