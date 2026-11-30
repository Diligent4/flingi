import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { currentUser } from "@/server/session";
import { exchangeSlackCode, revokeSlackToken, slackAccountEmail, verifySlackState } from "@/server/connectors/slack-dms";

/**
 * Finishes "Sign in with Slack". The Slack account must be the person's own
 * (same email as their Flingi account), so nobody can connect someone else's
 * messages. Their DMs become a private source whose stories always wait for them.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", req.url));
  const back = (q: string) => NextResponse.redirect(new URL(`/settings?${q}`, req.url));

  if (url.searchParams.get("error")) return back("error=slack_cancelled");
  const code = url.searchParams.get("code");
  if (!code || verifySlackState(url.searchParams.get("state") ?? "") !== user.id) return back("error=slack_state");

  let granted;
  try {
    granted = await exchangeSlackCode(code);
  } catch {
    return back("error=slack_sign_in_failed");
  }
  const tokenEnc = encryptSecret(granted.token);
  const email = await slackAccountEmail(granted.slackUserId, granted.token).catch(() => null);
  if (email !== user.email.toLowerCase()) {
    await revokeSlackToken(tokenEnc);
    return back("error=slack_use_your_own_account");
  }

  const existing = await db.connection.findFirst({ where: { provider: "SLACK", userId: user.id } });
  const data = { status: "ACTIVE" as const, accessTokenEnc: tokenEnc, scopes: granted.scopes, lastError: null };
  const connection = existing
    ? await db.connection.update({ where: { id: existing.id }, data })
    : await db.connection.create({ data: { ...data, provider: "SLACK", userId: user.id, label: "Slack direct messages" } });

  const externalId = `slack-dms:${granted.slackUserId}`;
  await db.source.deleteMany({ where: { connectionId: connection.id, externalId: { not: externalId } } });
  await db.source.upsert({
    where: { connectionId_externalId: { connectionId: connection.id, externalId } },
    create: {
      connectionId: connection.id,
      provider: "SLACK",
      externalId,
      name: "My Slack DMs",
      // Always waits for the person's OK, whatever their automatic-sharing setting.
      policy: "MANUAL",
      visibility: "PRIVATE",
      accessDomain: `user:${user.id}`,
    },
    update: { policy: "MANUAL", enabled: true },
  });
  await db.auditEvent.create({ data: { actorId: user.id, action: "connection.slack_dms.connected" } });
  return back("connected=Slack%20direct%20messages");
}
