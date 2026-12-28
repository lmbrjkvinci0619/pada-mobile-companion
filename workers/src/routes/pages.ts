// Snapshots of pada.org static pages + event prose backed by D1
// (`pada_org_pages`).
//
// POST { kind: "page" | "event", slug } -> { title, contentHtml,
// extractedText, fetchedAt, source }. Static slugs are allowlisted; event slugs
// must match the event slug regex. Fresh rows answer immediately, stale rows
// answer immediately plus a background refresh (`ctx.waitUntil`), misses wait
// for the upstream page (12 s timeout). Sanitization happens in
// `shared/padaExtract.ts`.

import type { D1Database, Env, ExecutionContext } from "../types.ts";
import { isRecord, jsonResponse, optionsResponse } from "../shared/cors.ts";
import { enforceRateLimit, readJsonBody, readTextCapped } from "../shared/http.ts";
import { configureRuntime, runtime } from "../shared/runtime.ts";
import {
  EVENT_SLUG_RE,
  PADA_STATIC_PAGE_PATHS,
  extractEventSummaryHtml,
  extractMainContent,
  extractTitle,
} from "../shared/padaExtract.ts";

const USER_AGENT = "Pada.org Mobile App/1.0";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PAGE_TTL = { freshMs: 7 * DAY, staleMs: 30 * DAY };
const EVENT_TTL = { freshMs: 14 * DAY, staleMs: 60 * DAY };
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
      return {
        kind: "error",
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        message: `Upstream returned ${res.status}`,
      };
    }
    const textResult = await readTextCapped(res, MAX_HTML_BYTES);
    if (!textResult.ok) {
      return { kind: "error", status: 413, message: "Upstream page too large" };
    }
    return { kind: "html", html: textResult.text, etag: res.headers.get("etag") };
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
    stale_until: new Date(now + ttl.freshMs + ttl.staleMs).toISOString(),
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

const PAGE_COLUMNS =
  "page_key, url, title, content_html, extracted_text, fetched_at, fresh_until, stale_until, etag, last_error";

async function readRow(db: D1Database, pageKey: string): Promise<PageRow | null> {
  try {
    return await db
      .prepare(`SELECT ${PAGE_COLUMNS} FROM pada_org_pages WHERE page_key = ?`)
      .bind(pageKey)
      .first<PageRow>();
  } catch (err) {
    console.error("pada-pages read error:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function upsertRow(db: D1Database, row: PageRow): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO pada_org_pages
          (page_key, url, title, content_html, extracted_text, fetched_at, fresh_until, stale_until, etag, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(page_key) DO UPDATE SET
           url = excluded.url,
           title = excluded.title,
           content_html = excluded.content_html,
           extracted_text = excluded.extracted_text,
           fetched_at = excluded.fetched_at,
           fresh_until = excluded.fresh_until,
           stale_until = excluded.stale_until,
           etag = excluded.etag,
           last_error = excluded.last_error`,
      )
      .bind(
        row.page_key,
        row.url,
        row.title,
        row.content_html,
        row.extracted_text,
        row.fetched_at,
        row.fresh_until,
        row.stale_until,
        row.etag,
        row.last_error,
      )
      .run();
  } catch (err) {
    console.error("pada-pages upsert error:", err instanceof Error ? err.message : String(err));
  }
}

async function refresh(
  db: D1Database,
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
        stale_until: new Date(now + refreshTtl.freshMs + refreshTtl.staleMs).toISOString(),
        last_error: null,
      };
      await upsertRow(db, refreshed);
      return { ok: true, row: refreshed };
    }
    if (upstream.kind === "html") {
      const extracted = extractFor(kind, upstream.html, url);
      const row = buildRow(pageKey, url, extracted, upstream.etag, extracted.missing ? NEGATIVE_TTL : ttl, now);
      await upsertRow(db, row);
      return { ok: true, row };
    }
    const status = upstream.kind === "error" ? upstream.status : 502;
    const message = upstream.kind === "error" ? upstream.message : "Empty upstream response";
    console.error(`pada-pages refresh failed for ${pageKey}: ${message}`);
    if (existing) {
      try {
        await db
          .prepare("UPDATE pada_org_pages SET last_error = ? WHERE page_key = ?")
          .bind(message.slice(0, 500), pageKey)
          .run();
      } catch (err) {
        console.error("pada-pages error telemetry failed:", err instanceof Error ? err.message : String(err));
      }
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

export async function handlePadaPages(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);
  if (req.method === "OPTIONS") return optionsResponse();
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const limited = await enforceRateLimit(env.DB, req, "pada-pages", 60, 60_000);
  if (limited) return limited;

  try {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);

    const kind = body.kind === "event" ? "event" : body.kind === "page" ? "page" : null;
    if (!kind) return jsonResponse({ error: "kind must be 'page' or 'event'" }, 400);
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!slug) return jsonResponse({ error: "Missing slug" }, 400);

    const orgUrl = runtime().padaOrgUrl;
    let url: string;
    if (kind === "page") {
      const path = PADA_STATIC_PAGE_PATHS[slug];
      if (!path) return jsonResponse({ error: "Unknown page slug" }, 400);
      url = `${orgUrl}${path}`;
    } else {
      if (!EVENT_SLUG_RE.test(slug)) return jsonResponse({ error: "Invalid event slug" }, 400);
      url = `${orgUrl}/e/${encodeURIComponent(slug)}`;
    }

    const pageKey = `${kind}:${slug}`;
    const ttl = kind === "page" ? PAGE_TTL : EVENT_TTL;
    const db = env.DB;
    const now = Date.now();
    const existing = await readRow(db, pageKey);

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
        const background = refresh(db, pageKey, kind, url, existing, ttl);
        ctx.waitUntil(background.catch(() => {}));
        if (rowIsMissing(existing)) {
          const result = await background;
          if (result.ok) {
            if (rowIsMissing(result.row)) return jsonResponse({ error: "No content", missing: true }, 404);
            return rowResponse(result.row, "upstream");
          }
          return jsonResponse({ error: result.message }, result.status);
        }
        return rowResponse(existing, "stale");
      }

      const result = await refresh(db, pageKey, kind, url, existing, ttl);
      if (result.ok) {
        if (rowIsMissing(result.row)) return jsonResponse({ error: "No content", missing: true }, 404);
        return rowResponse(result.row, "upstream");
      }
      if (rowIsMissing(existing)) {
        return jsonResponse({ error: result.message }, result.status);
      }
      return rowResponse({ ...existing, last_error: result.message }, "stale-error");
    }

    const result = await refresh(db, pageKey, kind, url, null, ttl);
    if (!result.ok) return jsonResponse({ error: result.message }, result.status);
    if (rowIsMissing(result.row)) {
      return jsonResponse({ error: "No content", missing: true }, 404);
    }
    return rowResponse(result.row, "upstream");
  } catch (err) {
    console.error("pada-pages error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}
