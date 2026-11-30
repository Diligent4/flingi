import { NextResponse } from "next/server";
import { currentUser } from "@/server/session";
import { companyEmail } from "@/server/connectors/gmail";
import { calendarAuthUrl, calendarConfigured } from "@/server/connectors/gcal";

/** Starts Google Calendar consent. Google returns to the Gmail callback URL, which hands Calendar consents on. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", req.url));
  if (!calendarConfigured()) return NextResponse.redirect(new URL("/settings?error=calendar_not_configured", req.url));
  if (!(await companyEmail(user.email))) return NextResponse.redirect(new URL("/settings?error=calendar_company_accounts_only", req.url));
  return NextResponse.redirect(calendarAuthUrl(user.id, user.email));
}
