import { NextResponse } from "next/server";
import { currentUser } from "@/server/session";
import { companyEmail } from "@/server/connectors/gmail";
import { directoryAuthUrl, directoryConfigured } from "@/server/google-directory";

/** Starts an administrator's consent to read the company's Google directory. Google returns to the Gmail callback URL, which hands it on. */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/signin", req.url));
  if (user.role !== "ADMIN") return NextResponse.redirect(new URL("/settings?error=google_directory_admins_only", req.url));
  if (!directoryConfigured()) return NextResponse.redirect(new URL("/settings?error=google_directory_not_configured", req.url));
  if (!(await companyEmail(user.email))) return NextResponse.redirect(new URL("/settings?error=google_directory_company_accounts_only", req.url));
  return NextResponse.redirect(directoryAuthUrl(user.id, user.email));
}
