import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";
import { fetchJson } from "@/server/connectors/http";
import { slackToken } from "@/server/connectors/slack";
import { workspaceDomains } from "@/server/workspaces";
import { nextAvatar } from "@/lib/avatars";

/**
 * People directory. Flingi needs to know who people are before they sign in,
 * so a Slack message or a HubSpot deal can be attributed to the right person
 * and land in their digest. People are provisioned from the Slack workspace,
 * limited to company email domains. They are not shared about automatically
 * until they sign in for the first time (see User.activatedAt).
 */


export function isAdminEmail(email: string) {
  const admins = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.toLowerCase());
}

interface SlackMember {
  id: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  real_name?: string;
  profile?: { email?: string; real_name?: string; title?: string; image_72?: string; image_192?: string; is_custom_image?: boolean };
}

/** Stable, pleasant avatar hue from an email. */
function hueFor(email: string) {
  let h = 0;
  for (const ch of email) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export async function syncSlackDirectory(): Promise<{ provisioned: number; linked: number; skipped: number }> {
  const token = slackToken();
  if (!token) return { provisioned: 0, linked: 0, skipped: 0 };
  const domains = await workspaceDomains();
  const result = { provisioned: 0, linked: 0, skipped: 0 };

  let cursor = "";
  do {
    const page = await fetchJson<{ ok: boolean; error?: string; members: SlackMember[]; response_metadata?: { next_cursor?: string } }>(
      `https://slack.com/api/users.list?${new URLSearchParams({ limit: "200", ...(cursor ? { cursor } : {}) })}`,
      { headers: { Authorization: `Bearer ${token}` } },
      { label: "Slack users.list" },
    );
    if (!page.ok) throw new Error(`Slack users.list: ${page.error}`);
    for (const m of page.members) {
      const email = m.profile?.email?.toLowerCase();
      const domain = email?.split("@")[1];
      // Guests and people outside the company domains are never provisioned.
      if (!email || !domain || m.deleted || m.is_bot || m.is_restricted || m.is_ultra_restricted || !domains.includes(domain)) {
        result.skipped++;
        continue;
      }
      const existing = await db.user.findUnique({ where: { email } });
      // Only a photo they chose: Slack's default is a coloured letter, and our initials do that better.
      const photo = m.profile?.is_custom_image ? (m.profile.image_192 ?? m.profile.image_72 ?? null) : null;
      const name = m.profile?.real_name || m.real_name || email.split("@")[0];
      const user = existing
        ? await db.user.update({
            where: { id: existing.id },
            data: {
              title: existing.title ?? (m.profile?.title || null),
              // Ranked against Google pictures in nextAvatar; follows changes, and a removed Slack photo goes with it.
              ...nextAvatar(existing, "SLACK", photo),
              role: isAdminEmail(email) ? ("ADMIN" as const) : ("MEMBER" as const),
            },
          })
        : await db.user.create({
            data: {
              email,
              name,
              title: m.profile?.title || null,
              avatarUrl: photo,
              avatarSource: photo ? "SLACK" : null,
              avatarHue: hueFor(email),
              role: isAdminEmail(email) ? "ADMIN" : "MEMBER",
            },
          });
      if (!existing) result.provisioned++;
      await db.providerIdentity.upsert({
        where: { workspaceId_provider_externalId: { workspaceId: await requireWorkspaceId("Slack people"), provider: "SLACK", externalId: m.id } },
        create: { provider: "SLACK", externalId: m.id, userId: user.id },
        update: { userId: user.id },
      });
      result.linked++;
    }
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor);
  return result;
}
