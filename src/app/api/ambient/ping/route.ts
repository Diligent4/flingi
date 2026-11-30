import { NextResponse } from "next/server";
import { runInWorkspace } from "@/lib/tenant";
import { AmbientPing, ambientEnabled, MAX_PING_BYTES, ownerOfAmbientToken, recordAmbientPing } from "@/server/ambient";

/**
 * Status ping from a computer's Black Box sweep (`bb ambient sweep`), about Diligent4 Ambient bundles it
 * sent to the person's vault. Metadata only. Authorization: Bearer <the token from Settings>.
 */
export async function POST(req: Request) {
  if (!ambientEnabled()) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_PING_BYTES) return tooLarge();

  const auth = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(auth.trim())?.[1] ?? "";
  const owner = await ownerOfAmbientToken(token);
  if (!owner) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  const text = await readLimited(req, MAX_PING_BYTES);
  if (text === null) return tooLarge();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }
  const parsed = AmbientPing.safeParse(json);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(body)"))].join(", ");
    return NextResponse.json({ ok: false, error: `invalid ping: ${fields}` }, { status: 400 });
  }

  const outcome = await runInWorkspace(owner.workspaceId, () => recordAmbientPing(owner.userId, owner.tokenId, parsed.data));
  if (outcome === "too_many_devices") return NextResponse.json({ ok: false, error: "too many computers paired" }, { status: 429 });
  // A second ping within a minute is answered but not stored.
  return NextResponse.json({ ok: true });
}

const tooLarge = () => NextResponse.json({ ok: false, error: "body too large" }, { status: 413 });

/** The body as text, or null once it passes `max` bytes (stops reading there). */
async function readLimited(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
