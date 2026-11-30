import { NextResponse } from "next/server";
import { runInWorkspace } from "@/lib/tenant";
import { ensureEnvWorkspace } from "@/server/workspaces";
import { verifyGithubSignature, fetchPullRequestEvent, githubClient, importantLabels, issueEvent, releaseEvent } from "@/server/connectors/github";
import { alreadyDelivered, findSource, recordDelivery } from "@/server/webhooks";
import { ingestEvents } from "@/server/pipeline/ingest";
import type { NormalizedEvent } from "@/server/pipeline/types";

/**
 * GitHub webhook: pull_request (merged), release (published), issues (labeled
 * as important). Events are only ingested for repositories an administrator
 * added as sources; story generation runs on the next pipeline pass, after the
 * settle window, so related changes can be consolidated.
 */
/** Verified with the environment's signing secret, so it belongs to the environment-configured workspace. */
export async function POST(req: Request) {
  return runInWorkspace(await ensureEnvWorkspace(), () => handle(req));
}

async function handle(req: Request) {
  const raw = await req.text();
  if (!(await verifyGithubSignature(raw, req.headers.get("x-hub-signature-256")))) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }
  const delivery = req.headers.get("x-github-delivery");
  if (await alreadyDelivered("GITHUB", delivery)) return NextResponse.json({ ok: true, duplicate: true });

  const event = req.headers.get("x-github-event");
  const body = JSON.parse(raw);
  const repo: string | undefined = body.repository?.full_name;
  if (event === "ping" || !repo) {
    await recordDelivery("GITHUB", delivery);
    return NextResponse.json({ ok: true });
  }
  const source = await findSource("GITHUB", repo);
  if (!source) {
    await recordDelivery("GITHUB", delivery);
    return NextResponse.json({ ok: true, ignored: "repository is not an approved source" });
  }

  let ev: NormalizedEvent | null = null;
  if (event === "pull_request" && body.action === "closed" && body.pull_request?.merged) {
    ev = await fetchPullRequestEvent(await githubClient(), repo, body.pull_request.number);
  } else if (event === "release" && body.action === "published" && !body.release?.draft) {
    ev = releaseEvent(repo, body.release);
  } else if (event === "issues" && ["opened", "labeled"].includes(body.action)) {
    const labels: string[] = (body.issue?.labels ?? []).map((l: { name: string }) => l.name.toLowerCase());
    if (labels.some((l) => importantLabels().includes(l))) ev = issueEvent(repo, body.issue);
  }

  const result = ev ? await ingestEvents(source, [ev]) : null;
  await recordDelivery("GITHUB", delivery);
  return NextResponse.json({ ok: true, result });
}
