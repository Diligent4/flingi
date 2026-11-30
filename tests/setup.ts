import dotenv from "dotenv";

dotenv.config({ quiet: true });

// Tests only ever run against TEST_DATABASE_URL, and refuse to run if it is the main database.
const test = process.env.TEST_DATABASE_URL;
if (!test) throw new Error("TEST_DATABASE_URL must be set to run tests");
if (process.env.DATABASE_URL && new URL(test).href === new URL(process.env.DATABASE_URL).href) {
  throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
}
process.env.DATABASE_URL = test;
process.env.DEMO_MODE = "true";
process.env.ALLOWED_EMAIL_DOMAINS = "pulse.test";
delete process.env.ANTHROPIC_API_KEY;
// Tests that need the company Black Box vault set it themselves.
delete process.env.BLACKBOX_DEFAULT_ENDPOINT;
delete process.env.BLACKBOX_DEFAULT_TOKEN;

// Tests act for one workspace by default (created by resetDb in helpers.ts).
// Isolation tests switch with runInWorkspace, which takes precedence.
import { setWorkspaceResolver } from "@/lib/tenant";
export const TEST_WORKSPACE = "ws_test";
setWorkspaceResolver(async () => TEST_WORKSPACE);
