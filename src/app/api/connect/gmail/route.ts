import { NextResponse } from "next/server";
import { currentUser } from "@/server/session";
import { companyEmail, gmailAuthUrl, gmailConfigured } from "@/server/connectors/gmail";

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", req.url));
  if (!gmailConfigured()) return NextResponse.redirect(new URL("/settings?error=gmail_not_configured", req.url));
  if (!(await companyEmail(user.email))) return NextResponse.redirect(new URL("/settings?error=gmail_company_accounts_only", req.url));
  return NextResponse.redirect(gmailAuthUrl(user.id, user.email));
}
