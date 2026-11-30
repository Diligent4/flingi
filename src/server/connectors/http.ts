/** JSON fetch with retries for 429 and 5xx, honouring Retry-After. */
export class HttpError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchJson<T>(url: string, init: RequestInit = {}, opts: { retries?: number; label?: string } = {}): Promise<T> {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(20_000) });
    if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
    const body = await res.text().catch(() => "");
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < retries) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 500 * 2 ** attempt);
      continue;
    }
    throw new HttpError(`${opts.label ?? "Request"} failed with ${res.status}`, res.status, body.slice(0, 500));
  }
}

export function truncate(s: string | null | undefined, max: number) {
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max)}\n[truncated]` : s;
}
