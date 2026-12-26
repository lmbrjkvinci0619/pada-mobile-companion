import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isRecord, jsonResponse, optionsResponse, type SupabaseLike } from "../_shared/cors.ts";
import { clientIp, createRateLimiter, readJsonBody } from "../_shared/http.ts";
import {
  EVENT_SLUG_RE,
  PADA_STATIC_PAGE_PATHS,
  extractEventSummaryHtml,
  extractMainContent,
  extractTitle,
} from "../_shared/padaExtract.ts";

// Snapshots of pada.org static pages + event prose (plan §7.4).
//
// POST { kind: "page" | "event", slug } -> { title, contentHtml, extractedText,
// fetchedAt, source }. Static slugs are allowlisted; event slugs must match the
// slug regex. Fresh rows answer immediately, stale rows answer immediately plus
// a background refresh (`EdgeRuntime.waitUntil`), misses wait for the upstream
// page (12 s timeout). Sanitization happens in `_shared/padaExtract.ts`.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const PADA_ORG_URL = Deno.env.get("PADA_ORG_URL") ?? "https://pada.org";
const USER_AGENT = "Pada.org Mobile App/1.0";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PAGE_TTL = { freshMs: 7 * DAY, staleMs: 30 * DAY };
const EVENT_TTL = { freshMs: 14 * DAY, staleMs: 60 * DAY };
// A page that parsed to no usable content is cached only briefly so a fixed
// upstream page or a transient extraction miss recovers quickly.
const NEGATIVE_TTL = { freshMs: HOUR, staleMs: 6 * HOUR };
const FETCH_TIMEOUT_MS = 12_000;
const MAX_HTML_BYTES = 3_000_000;

interface PageRow {
  page_key: string;
  url: string;
  title: string | null;
  content_html: string;
  extracted_text: string | null;
  fetched_at: string;
  fresh_until: string;
  stale_until: string;
  etag: string | null;
  last_error: string | null;
}

interface Extracted {
  title: string | null;
  contentHtml: string;
  extractedText: string | null;
  missing: boolean;
}

type RefreshResult =
  | { ok: true; row: PageRow }
  | { ok: false; status: number; message: string; row?: PageRow };

const inFlightRefresh = new Map<string, Promise<RefreshResult>>();
const rateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

const defaultWaitUntil = (promise: Promise<unknown>): void => {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(promise);
    return;
  }
  void promise.catch(() => {});
};

async function fetchUpstream(url: string, etag: string | null): Promise<
  | { kind: "not_modified" }
  | { kind: "html"; html: string; etag: string | null }
  | { kind: "error"; status: number; message: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { "User-Agent": USER_AGENT, Accept: "text/html" };
    if (etag) headers["If-None-Match"] = etag;
    const res = await fetch(url, { headers, signal: controller.signal });
    if (res.status === 304) {
      await res.body?.cancel().catch(() => {});
      return { kind: "not_modified" };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { kind: "error", status: res.status >= 400 && res.status < 600 ? res.status : 502, message: `Upstream returned ${res.status}` };
    }
    const contentLength = Number(res.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_HTML_BYTES) {
      await res.body?.cancel().catch(() => {});
      return { kind: "error", status: 413, message: "Upstream page too large" };
    }
    const html = await res.text();
    if (html.length > MAX_HTML_BYTES) {
      return { kind: "error", status: 413, message: "Upstream page too large" };
    }
    return { kind: "html", html, etag: res.headers.get("etag") };
  } catch (err) {
    return {
      kind: "error",
      status: 504,
      message: err instanceof Error ? err.message : "Upstream timeout",
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractFor(kind: "page" | "event", html: string, url: string): Extracted {
  if (kind === "event") {
    const summary = extractEventSummaryHtml(html, url);
    return {
      title: extractTitle(html),
      contentHtml: summary?.contentHtml ?? "",
      extractedText: summary?.text ?? null,
      missing: !summary,
    };
  }
  const main = extractMainContent(html, url);
  return {
    title: main.title,
    contentHtml: main.contentHtml,
    extractedText: main.text,
    missing: main.contentHtml.length === 0,
  };
}

function buildRow(
  pageKey: string,
  url: string,
  extracted: Extracted,
  etag: string | null,
  ttl: { freshMs: number; staleMs: number },
  now = Date.now(),
): PageRow {
  return {
    page_key: pageKey,
    url,
    title: extracted.title,
    content_html: extracted.contentHtml,
    extracted_text: extracted.extractedText,
    fetched_at: new Date(now).toISOString(),
    fresh_until: new Date(now + ttl.freshMs).toISOString(),
    stale_until: new Date(now + ttl.staleMs).toISOString(),
    etag,
    last_error: null,
  };
}

function rowResponse(row: PageRow, source: string): Response {
  return jsonResponse({
    title: row.title,
    contentHtml: row.content_html,
    extractedText: row.extracted_text,
    fetchedAt: row.fetched_at,
    source,
  });
}

function rowIsMissing(row: { content_html?: unknown }): boolean {
  return typeof row.content_html !== "string" || row.content_html.length === 0;
}

async function readRow(supabase: SupabaseLike, pageKey: string): Promise<PageRow | null> {
  const { data, error } = await supabase
    .from("pada_org_pages")
    .select("page_key, url, title, content_html, extracted_text, fetched_at, fresh_until, stale_until, etag, last_error")
    .eq("page_key", pageKey)
    .maybeSingle();
  if (error) {
    console.error("pada-pages read error:", error.message);
    return null;
  }
  return (data as PageRow | null) ?? null;
}

async function refresh(
  supabase: SupabaseLike,
  pageKey: string,
  kind: "page" | "event",
  url: string,
  existing: PageRow | null,
  ttl: { freshMs: number; staleMs: number },
): Promise<RefreshResult> {
  const existingInFlight = inFlightRefresh.get(pageKey);
  if (existingInFlight) return existingInFlight;
  const work = (async (): Promise<RefreshResult> => {
    const upstream = await fetchUpstream(url, existing?.etag ?? null);
    const now = Date.now();
    if (upstream.kind === "not_modified" && existing) {
      const refreshTtl = rowIsMissing(existing) ? NEGATIVE_TTL : ttl;
      const refreshed: PageRow = {
        ...existing,
        fetched_at: new Date(now).toISOString(),
        fresh_until: new Date(now + refreshTtl.freshMs).toISOString(),
        stale_until: new Date(now + refreshTtl.staleMs).toISOString(),
        last_error: null,
      };
      const { error } = await supabase.from("pada_org_pages").upsert(refreshed, { onConflict: "page_key" });
      if (error) console.error("pada-pages upsert error:", error.message);
      return { ok: true, row: refreshed };
    }
    if (upstream.kind === "html") {
      const extracted = extractFor(kind, upstream.html, url);
      const row = buildRow(
        pageKey,
        url,
        extracted,
        upstream.etag,
        extracted.missing ? NEGATIVE_TTL : ttl,
        now,
      );
      const { error } = await supabase.from("pada_org_pages").upsert(row, { onConflict: "page_key" });
      if (error) console.error("pada-pages upsert error:", error.message);
      return { ok: true, row };
    }
    const status = upstream.kind === "error" ? upstream.status : 502;
    const message = upstream.kind === "error" ? upstream.message : "Empty upstream response";
    if (existing) {
      await supabase
        .from("pada_org_pages")
        .update({ last_error: message.slice(0, 500) })
        .eq("page_key", pageKey)
        .then(() => {}, () => {});
    }
    return { ok: false, status, message };
  })();
  inFlightRefresh.set(pageKey, work);
  try {
    return await work;
  } finally {
    inFlightRefresh.delete(pageKey);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }
    if (rateLimiter.isLimited(clientIp(req))) {
      return jsonResponse({ error: "Rate limit exceeded" }, 429);
    }

    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);

    const kind = body.kind === "event" ? "event" : body.kind === "page" ? "page" : null;
    if (!kind) return jsonResponse({ error: "kind must be 'page' or 'event'" }, 400);
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!slug) return jsonResponse({ error: "Missing slug" }, 400);

    let url: string;
    if (kind === "page") {
      const path = PADA_STATIC_PAGE_PATHS[slug];
      if (!path) return jsonResponse({ error: "Unknown page slug" }, 400);
      url = `${PADA_ORG_URL}${path}`;
    } else {
      if (!EVENT_SLUG_RE.test(slug)) return jsonResponse({ error: "Invalid event slug" }, 400);
      url = `${PADA_ORG_URL}/e/${encodeURIComponent(slug)}`;
    }

    const pageKey = `${kind}:${slug}`;
    const ttl = kind === "page" ? PAGE_TTL : EVENT_TTL;
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const now = Date.now();
    const existing = await readRow(supabase, pageKey);

    if (existing) {
      const freshUntil = Date.parse(existing.fresh_until);
      const staleUntil = Date.parse(existing.stale_until);

      if (Number.isFinite(freshUntil) && now < freshUntil) {
        if (rowIsMissing(existing)) {
          return jsonResponse({ error: "No content", missing: true }, 404);
        }
        return rowResponse(existing, "fresh");
      }

      if (Number.isFinite(staleUntil) && now < staleUntil) {
        const background = refresh(supabase, pageKey, kind, url, existing, ttl);
        defaultWaitUntil(background.catch(() => {}));
        if (rowIsMissing(existing)) {
          // A stale negative cache entry: wait briefly for the refresh rather
          // than serving "missing" when the page may have gained content.
          const result = await background;
          if (result.ok) {
            if (rowIsMissing(result.row)) return jsonResponse({ error: "No content", missing: true }, 404);
            return rowResponse(result.row, "upstream");
          }
        }
        return rowResponse(existing, "stale");
      }

      // Past stale_until: await refresh but keep the old row as fallback.
      const result = await refresh(supabase, pageKey, kind, url, existing, ttl);
      if (result.ok) {
        if (rowIsMissing(result.row)) return jsonResponse({ error: "No content", missing: true }, 404);
        return rowResponse(result.row, "upstream");
      }
      if (rowIsMissing(existing)) {
        return jsonResponse({ error: result.message }, result.status);
      }
      return rowResponse({ ...existing, last_error: result.message }, "stale-error");
    }

    const result = await refresh(supabase, pageKey, kind, url, null, ttl);
    if (!result.ok) return jsonResponse({ error: result.message }, result.status);
    if (rowIsMissing(result.row)) {
      // Cache the negative result briefly so repeated opens don't hammer
      // pada.org, but tell the caller there is no prose.
      return jsonResponse({ error: "No content", missing: true }, 404);
    }
    return rowResponse(result.row, "upstream");
  } catch (err) {
    console.error("pada-pages error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
