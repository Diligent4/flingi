import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { currentUser } from "@/server/session";
import { companyEmail, exchangeGmailCode, grantedEmail, readState, revokeToken } from "@/server/connectors/gmail";
import { finishCalendarConnect } from "@/server/connectors/gcal";
import { finishDirectoryConnect } from "@/server/google-directory";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", req.url));

  // Gmail, Google Calendar and the company directory share this callback URL; the signed state says which one this is.
  const state = readState(url.searchParams.get("state") ?? "");
  const code = url.searchParams.get("code");
  if (!code || state?.userId !== user.id) return NextResponse.redirect(new URL("/settings?error=google_state", req.url));
  if (state.purpose === "calendar") return NextResponse.redirect(new URL(await finishCalendarConnect(user, code), req.url));
  if (state.purpose === "directory") return NextResponse.redirect(new URL(await finishDirectoryConnect(user, code), req.url));
  if (state.purpose !== "gmail") return NextResponse.redirect(new URL("/settings?error=google_state", req.url));

  if (!(await companyEmail(user.email))) return NextResponse.redirect(new URL("/settings?error=gmail_company_accounts_only", req.url));

  const tokens = await exchangeGmailCode(code);
  // The mailbox must be the person's own company account, not a personal one.
  const granted = await grantedEmail(tokens.access_token);
  if (!granted?.verified || granted.email !== user.email.toLowerCase() || !(await companyEmail(granted.email))) {
    await revokeToken(tokens.refresh_token ?? tokens.access_token);
    return NextResponse.redirect(new URL("/settings?error=gmail_use_your_company_account", req.url));
  }
  const existing = await db.connection.findFirst({ where: { provider: "GMAIL", userId: user.id } });
  const data = {
    status: "ACTIVE" as const,
    accessTokenEnc: encryptSecret(tokens.access_token),
    refreshTokenEnc: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : (existing?.refreshTokenEnc ?? null),
    tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000),
    scopes: tokens.scope.split(" "),
    lastError: null,
  };
  const connection = existing
    ? await db.connection.update({ where: { id: existing.id }, data })
    : await db.connection.create({ data: { ...data, provider: "GMAIL", userId: user.id, label: `Gmail (${user.email})` } });

  await db.source.upsert({
    where: { connectionId_externalId: { connectionId: connection.id, externalId: "mailbox" } },
    create: {
      connectionId: connection.id,
      provider: "GMAIL",
      externalId: "mailbox",
      name: "Gmail",
      policy: "REVIEW_WINDOW",
      visibility: "PRIVATE",
      accessDomain: `user:${user.id}`,
    },
    update: {},
  });
  await db.auditEvent.create({ data: { actorId: user.id, action: "connection.gmail.connected" } });
  return NextResponse.redirect(new URL("/settings?connected=gmail", req.url));
}
