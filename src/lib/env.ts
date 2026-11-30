import "server-only";
import { setting } from "@/lib/setting";

/** Server-side configuration. Nothing here is ever sent to the browser. */
export const env = {
  demoMode: process.env.DEMO_MODE === "true",
  appUrl: process.env.APP_URL ?? "http://localhost:3000",
  allowedEmailDomains: (process.env.ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean),
  cronSecret: process.env.CRON_SECRET,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  anthropicModel: setting("MODEL") ?? "claude-opus-5-5",
  googleAuthConfigured: Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET),
};

export function aiConfigured() {
  return Boolean(env.anthropicApiKey);
}
