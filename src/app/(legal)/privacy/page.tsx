import type { Metadata } from "next";
import { Contact, UPDATED } from "../shared";

export const metadata: Metadata = { title: "Privacy · Flingi", description: "What Flingi reads, what it keeps, and who sees it." };

export default function PrivacyPage() {
  const days = Number(process.env.RETENTION_DAYS ?? 90);
  return (
    <>
      <h1>Privacy</h1>
      <p className="text-[14px] text-ink/50">Last updated {UPDATED}</p>
      <p>
        Flingi turns your team&apos;s work into a short internal feed. It is used by companies for their own employees: your company decides which
        tools Flingi may read, and only people with a company email address can sign in.
      </p>

      <h2>What Flingi collects</h2>
      <ul>
        <li>
          <strong>Your account:</strong> your name, work email and profile picture, from Google sign-in, your company&apos;s Google Workspace directory (when an administrator connects it) and your company&apos;s Slack directory.
        </li>
        <li>
          <strong>Company sources</strong> your administrators connect: GitHub pull requests, issues and releases; messages in public Slack channels;
          CRM deals; Linear and Jira project updates and notable issues.
        </li>
        <li>
          <strong>Your own sources</strong>, only if you connect them: your Gmail, your Google Calendar (meetings with people outside the company), your Read.ai meeting notes, and your Slack direct messages.
        </li>
        <li>
          <strong>What you do in Flingi:</strong> posts you write or approve, reactions, replies, and which posts you&apos;ve seen.
        </li>
      </ul>

      <h2>How it&apos;s used</h2>
      <p>
        Only to write and show your team&apos;s feed. Flingi reads new records, decides which are worth sharing, and drafts short stories about them.
        Stories drawn from your own sources go to you first and are never shared without passing your review. Stories from direct messages always
        wait for your explicit approval.
      </p>
      <p>
        Drafting uses Claude, from Anthropic, under its commercial terms, which don&apos;t allow your data to be used to train its models. Flingi does
        not sell your data, show ads, or use your data for anything outside the service.
      </p>

      <h2>Google user data</h2>
      <p>
        Flingi&apos;s use and transfer of information received from Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" className="font-medium text-indigo underline-offset-2 hover:underline">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements. Gmail access is read-only, used only to draft stories for your own review, and never read by people
        except you.
      </p>

      <h2>Who sees what</h2>
      <p>
        Published posts are visible to everyone in your company&apos;s Flingi. What Flingi reads from your own sources is visible only to you, until
        you approve a story. Administrators can manage company sources and hide posts; they can&apos;t read your private sources.
      </p>

      <h2>How long it&apos;s kept</h2>
      <p>
        Records read from your sources are deleted after {Number.isFinite(days) && days > 0 ? days : 90} days, unless a story waiting for review still
        depends on them. Published posts stay until they&apos;re removed. When you disconnect a source, its records and access are deleted, and
        access tokens are revoked where the service allows.
      </p>

      <h2>Security</h2>
      <p>Access tokens are encrypted at rest, connections use HTTPS, and each company&apos;s data is kept separate from every other company&apos;s.</p>

      <h2>Your choices</h2>
      <p>
        You can disconnect your sources, turn off automatic sharing, set how much detail stories may include, and list things stories must never
        mention, all in Settings. To have your account deleted, <Contact />.
      </p>

      <h2>Changes</h2>
      <p>If this policy changes in a way that matters, the date above changes and Flingi will say so in the app.</p>
    </>
  );
}
