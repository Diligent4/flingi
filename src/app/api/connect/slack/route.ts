import { NextResponse } from "next/server";
import { currentUser } from "@/server/session";
import { companyEmail } from "@/server/connectors/gmail";
import { slackAuthUrl, slackDmsConfigured } from "@/server/connectors/slack-dms";

/** Starts "Sign in with Slack" for the person's own direct messages. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", req.url));
  if (!slackDmsConfigured()) return NextResponse.redirect(new URL("/settings?error=slack_not_configured", req.url));
  if (!(await companyEmail(user.email))) return NextResponse.redirect(new URL("/settings?error=slack_company_accounts_only", req.url));
  return NextResponse.redirect(slackAuthUrl(user.id));
}
