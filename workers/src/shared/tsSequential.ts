// Sequential TopScore GET helper for notification recipient resolution and
// staff mirror sync. These paths intentionally pace requests (TopScore rate
// limits aggressively) and retry 429s with Retry-After.

import { runtime } from "./runtime.ts";

export const TS_USER_AGENT = "Pada.org Mobile App/1.0";
export const TS_REQUEST_DELAY_MS = 400;

export interface SequentialTsResult {
  status: number;
  body: unknown;
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function tsGetSequential(
  path: string,
  token: string,
  options: { attempts?: number; delayMs?: number; timeoutMs?: number } = {},
): Promise<unknown | null> {
  const attempts = options.attempts ?? 4;
  const delayMs = options.delayMs ?? TS_REQUEST_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? 8000;
  if (delayMs > 0) await sleepMs(delayMs);
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${runtime().topscoreBaseUrl}${path}`, {
        headers: {
          "User-Agent": TS_USER_AGENT,
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
      if (res.status === 429) {
        await res.body?.cancel().catch(() => {});
        const retryAfter = Number(res.headers.get("retry-after") ?? "5");
        const waitSeconds = Number.isFinite(retryAfter) ? retryAfter : 5;
        console.warn(`TopScore rate limited on ${path}; retrying in ${waitSeconds * 1000}ms`);
        await sleepMs(waitSeconds * 1000);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        console.error(`TopScore GET ${path} -> ${res.status}`);
        return null;
      }
      try {
        return await res.json();
      } catch {
        return null;
      }
    } catch (err) {
      console.error(`TopScore GET ${path} failed:`, err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  console.error(`TopScore GET ${path} -> still rate limited after retries`);
  return null;
}
