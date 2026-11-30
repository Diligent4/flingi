/**
 * Adds a customer company.
 *
 *   pnpm workspace:create --name "Acme" --slug acme --domains acme.com,acme.io --admins dana@acme.com
 *
 * People with an email on one of the domains can sign in with Google and land
 * in this workspace. The listed admins are created up front as administrators.
 * Re-running with the same slug adds domains and admins; it never moves a
 * domain that already belongs to another workspace.
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";

const { values } = parseArgs({
  options: { name: { type: "string" }, slug: { type: "string" }, domains: { type: "string" }, admins: { type: "string", default: "" } },
});
const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const name = values.name?.trim();
const slug = values.slug?.trim().toLowerCase();
const domains = list(values.domains);
const admins = list(values.admins);
if (!name || !slug || !/^[a-z0-9-]{2,40}$/.test(slug) || domains.length === 0) {
  console.error('Usage: pnpm workspace:create --name "Acme" --slug acme --domains acme.com[,acme.io] [--admins a@acme.com,b@acme.com]');
  process.exit(1);
}

const workspace = await rootDb.workspace.upsert({ where: { slug }, create: { name, slug }, update: { name } });
for (const domain of domains) {
  const owner = await rootDb.workspaceDomain.findUnique({ where: { domain } });
  if (owner && owner.workspaceId !== workspace.id) {
    console.error(`  ${domain} already belongs to another workspace; skipped`);
    continue;
  }
  await rootDb.workspaceDomain.upsert({ where: { domain }, create: { domain, workspaceId: workspace.id }, update: {} });
  console.log(`  domain ${domain}`);
}
const owned = (await rootDb.workspaceDomain.findMany({ where: { workspaceId: workspace.id } })).map((d) => d.domain);
await runInWorkspace(workspace.id, async () => {
  for (const email of admins) {
    if (!owned.includes(email.split("@")[1] ?? "")) {
      console.error(`  ${email} isn't on one of this workspace's domains; skipped`);
      continue;
    }
    const taken = await rootDb.user.findUnique({ where: { email } });
    if (taken && taken.workspaceId !== workspace.id) {
      console.error(`  ${email} already belongs to another workspace; skipped`);
      continue;
    }
    await db.user.upsert({ where: { email }, create: { email, name: email.split("@")[0], role: "ADMIN" }, update: { role: "ADMIN" } });
    console.log(`  admin ${email}`);
  }
});
console.log(`Workspace "${workspace.name}" (${workspace.slug}) is ready.`);
await rootDb.$disconnect();
