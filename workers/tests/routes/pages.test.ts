import { beforeEach, describe, expect, it } from "vitest";
import { handlePadaPages } from "../../src/routes/pages.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, jsonRequest, mockFetch, testContext } from "../helpers/d1.ts";

let ipCounter = 0;
function req(body: unknown): Request {
  ipCounter++;
  return jsonRequest("https://api.test/v1/pada-pages", body, { "cf-connecting-ip": `10.1.0.${ipCounter}` });
}

function envWith(db: ReturnType<typeof createTestD1>["db"], extra: Partial<Env> = {}): Env {
  return { DB: db, PADA_ORG_URL: "https://pada.org", ...extra } as unknown as Env;
}

const PAGE_HTML =
  '<html><head><title>About PADA</title></head><body><div class="main-content"><h1>About PADA</h1><p>Hello <a href="/rules">rules</a></p></main></div></body></html>';

describe("pada-pages route", () => {
  beforeEach(() => {
    ipCounter = 0;
  });

  it("validates kind and slug", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    const ctx = testContext();

    const badKind = await handlePadaPages(req({ kind: "nope", slug: "about" }), env, ctx);
    expect(badKind.status).toBe(400);
    expect((await badKind.json()).error).toContain("kind");

    const unknownSlug = await handlePadaPages(req({ kind: "page", slug: "not-a-page" }), env, ctx);
    expect(unknownSlug.status).toBe(400);
    expect((await unknownSlug.json()).error).toBe("Unknown page slug");

    const badEvent = await handlePadaPages(req({ kind: "event", slug: "../evil" }), env, ctx);
    expect(badEvent.status).toBe(400);
    expect((await badEvent.json()).error).toBe("Invalid event slug");
  });

  it("fetches and extracts a static page, then serves the fresh snapshot", async () => {
    const { db } = createTestD1();
    mockFetch((url) => {
      expect(url).toBe("https://pada.org/history-mission-core-values");
      return new Response(PAGE_HTML, { status: 200, headers: { "Content-Type": "text/html", ETag: '"v1"' } });
    });

    const first = await handlePadaPages(req({ kind: "page", slug: "about" }), envWith(db), testContext());
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.title).toBe("About PADA");
    expect(body.source).toBe("upstream");
    expect(body.contentHtml).toContain("Hello");
    expect(body.contentHtml).toContain("https://pada.org/rules");
    expect(body.extractedText).toContain("About PADA");

    let fetches = 0;
    mockFetch(() => {
      fetches++;
      return new Response("unexpected", { status: 500 });
    });
    const second = await handlePadaPages(req({ kind: "page", slug: "about" }), envWith(db), testContext());
    expect(second.status).toBe(200);
    const cached = await second.json();
    expect(cached.source).toBe("fresh");
    expect(cached.contentHtml).toBe(body.contentHtml);
    expect(fetches).toBe(0);
  });

  it("caches missing event prose as a negative snapshot", async () => {
    const { db } = createTestD1();
    let fetches = 0;
    mockFetch(() => {
      fetches++;
      return new Response("<html><body><p>No summary here</p></body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    });
    const env = envWith(db);
    const first = await handlePadaPages(req({ kind: "event", slug: "summer-league" }), env, testContext());
    expect(first.status).toBe(404);
    expect(await first.json()).toEqual({ error: "No content", missing: true });

    const row = await db
      .prepare("SELECT page_key, content_html FROM pada_org_pages WHERE page_key = 'event:summer-league'")
      .first<{ page_key: string; content_html: string }>();
    expect(row?.content_html).toBe("");

    const second = await handlePadaPages(req({ kind: "event", slug: "summer-league" }), env, testContext());
    expect(second.status).toBe(404);
    expect(fetches).toBe(1);
  });

  it("serves a stale snapshot immediately and refreshes via waitUntil (revalidating with ETag)", async () => {
    const { db } = createTestD1();
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO pada_org_pages
          (page_key, url, title, content_html, extracted_text, fetched_at, fresh_until, stale_until, etag, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(
        "page:about",
        "https://pada.org/history-mission-core-values",
        "Old title",
        "<p>Old body</p>",
        "Old body",
        new Date(now - 10 * 86_400_000).toISOString(),
        new Date(now - 60_000).toISOString(),
        new Date(now + 86_400_000).toISOString(),
        '"v1"',
      )
      .run();

    let seenIfNoneMatch: string | null = null;
    mockFetch((_url, init) => {
      seenIfNoneMatch = new Headers(init?.headers).get("if-none-match");
      return new Response(null, { status: 304 });
    });

    const ctx = testContext();
    const res = await handlePadaPages(req({ kind: "page", slug: "about" }), envWith(db), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("stale");
    expect(body.contentHtml).toBe("<p>Old body</p>");

    await ctx.settle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seenIfNoneMatch).toBe('"v1"');
    const row = await db
      .prepare("SELECT fresh_until, fetched_at FROM pada_org_pages WHERE page_key = 'page:about'")
      .first<{ fresh_until: string; fetched_at: string }>();
    expect(Date.parse(row!.fresh_until)).toBeGreaterThan(now);
  });

  it("returns upstream errors from a fresh negative cache miss as JSON errors", async () => {
    const { db } = createTestD1();
    mockFetch(() => jsonBody({ error: "nope" }, 503));
    const res = await handlePadaPages(req({ kind: "page", slug: "rules" }), envWith(db), testContext());
    expect(res.status).toBe(503);
  });
});
