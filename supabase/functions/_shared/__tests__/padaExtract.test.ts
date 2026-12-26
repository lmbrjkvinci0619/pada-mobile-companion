import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  EVENT_SLUG_RE,
  PADA_STATIC_PAGE_PATHS,
  decodeEntities,
  extractEventSummaryHtml,
  extractMainContent,
  htmlToText,
  sanitizeHtml,
  sanitizeUrl,
} from "../padaExtract.ts";

Deno.test("sanitizeHtml drops scripts, styles, iframes, forms and event handlers", () => {
  const input = `
    <div class="main-content">
      <p onclick="steal()">Hello <strong>world</strong></p>
      <script>alert("xss")</script>
      <style>.x { color: red }</style>
      <iframe src="https://evil.example/"></iframe>
      <form action="/steal"><input name="q" /><button>Go</button></form>
      <img src="/images/a.png" onerror="alert(1)" alt="Logo" />
      <a href="javascript:alert(1)">bad</a>
      <a href="/rules">Rules</a>
    </div>`;
  const out = sanitizeHtml(input, "https://pada.org/about");
  assert(!out.includes("<script"));
  assert(!out.includes("<style"));
  assert(!out.includes("<iframe"));
  assert(!out.includes("<form"));
  assert(!out.includes("onclick"));
  assert(!out.includes("onerror"));
  assert(!out.includes("javascript:"));
  assertStringIncludes(out, '<strong>world</strong>');
  assertStringIncludes(out, 'src="https://pada.org/images/a.png"');
  assertStringIncludes(out, 'href="https://pada.org/rules"');
  assertStringIncludes(out, 'rel="noopener noreferrer"');
  assertStringIncludes(out, 'alt="Logo"');
});

Deno.test("sanitizeHtml drops nested/dropped tag content even when unclosed", () => {
  const input = `<p>Keep</p><svg><circle/></svg><script>let x = 1 < 2;</script><p>Tail</p>`;
  const out = sanitizeHtml(input, "https://pada.org");
  assertStringIncludes(out, "Keep");
  assertStringIncludes(out, "Tail");
  assert(!out.includes("let x"));
  assert(!out.includes("circle"));
});

Deno.test("sanitizeUrl allows http(s) and mailto, rejects active schemes and bad hosts", () => {
  assertEquals(sanitizeUrl("/e/summer", "https://pada.org/resources", true), "https://pada.org/e/summer");
  assertEquals(sanitizeUrl("mailto:info@pada.org", "https://pada.org", true), "mailto:info@pada.org");
  assertEquals(sanitizeUrl("mailto:info@pada.org", "https://pada.org", false), null);
  assertEquals(sanitizeUrl("javascript:alert(1)", "https://pada.org", true), null);
  assertEquals(sanitizeUrl("data:text/html,<script>", "https://pada.org", true), null);
  assertEquals(sanitizeUrl("ftp://pada.org/file", "https://pada.org", true), null);
  assertEquals(sanitizeUrl("https://example.com/x", "https://pada.org", true), "https://example.com/x");
});

Deno.test("decodeEntities + htmlToText produce readable plain text", () => {
  assertEquals(decodeEntities("A &amp; B &#39;quoted&#39; &#x2014; ok &nbsp;"), "A & B 'quoted' — ok  ");
  const text = htmlToText("<head><title>T</title></head><p>Line one</p><p>Line &amp; two</p><script>x()</script>");
  assertEquals(text, "Line one\n\nLine & two");
});

Deno.test("extractMainContent prefers the main-content column over site chrome", () => {
  const html = `
    <html><head><title>Rules | PADA</title></head>
    <body>
      <header><nav><a href="/">Home</a></nav></header>
      <main>
        <h1>Rules</h1>
        <div class="main-content-inner">
          <h2>USA Ultimate</h2>
          <p>Section one.</p>
          <div class="main-content"><p>Nested content</p></div>
        </div>
      </main>
      <footer>Copyright PADA</footer>
    </body></html>`;
  const result = extractMainContent(html, "https://pada.org/rules");
  assertEquals(result.title, "Rules | PADA");
  assertStringIncludes(result.contentHtml, "<h2>USA Ultimate</h2>");
  assertStringIncludes(result.contentHtml, "Nested content");
  assert(!result.contentHtml.includes("Copyright PADA"));
  assert(!result.contentHtml.includes("<nav"));
  assertStringIncludes(result.text, "Section one.");
});

Deno.test("extractMainContent falls back to <main> and then body", () => {
  const html = `<body><header>Top</header><main><h1>About</h1><p>Hello</p></main><footer>Bottom</footer></body>`;
  const result = extractMainContent(html, "https://pada.org/history-mission-core-values");
  assertStringIncludes(result.contentHtml, "Hello");
  assertEquals(result.title, "About");
  assert(!result.contentHtml.includes("Bottom"));
});

Deno.test("extractEventSummaryHtml isolates the CMS event summary region", () => {
  const html = `
    <main>
      <div id="cms-area-123-event_summary" class="cms-area">
        <h2>Summer League 2026</h2>
        <p>Starts <strong>June 1</strong>. <a href="/rules">Rules</a>.</p>
        <script>alert(1)</script>
      </div>
      <div id="cms-area-456-event_details">
        <p>Should not be included</p>
      </div>
      <footer>Site footer</footer>
    </main>`;
  const result = extractEventSummaryHtml(html, "https://pada.org/e/summer-league-2026");
  assert(result);
  assertStringIncludes(result!.contentHtml, "<h2>Summer League 2026</h2>");
  assertStringIncludes(result!.contentHtml, 'href="https://pada.org/rules"');
  assert(!result!.contentHtml.includes("Should not be included"));
  assert(!result!.contentHtml.includes("<script"));
  assert(!result!.contentHtml.includes("Site footer"));
  assertStringIncludes(result!.text, "Starts June 1.");
});

Deno.test("extractEventSummaryHtml returns null when no summary area exists", () => {
  const result = extractEventSummaryHtml("<main><p>No CMS area</p></main>", "https://pada.org/e/x");
  assertEquals(result, null);
});

Deno.test("static page allowlist covers the 17 PADA_PAGES slugs", () => {
  const expected = [
    "about", "new-to-pada", "youth", "rules", "resources", "fields",
    "spirit-reporting", "captains-packet", "posts", "pada-hall-of-fame",
    "volunteering-for-pada", "scholarships", "community", "financials",
    "philly-leagues", "satellite-leagues", "pada-event-calendar",
  ];
  assertEquals(Object.keys(PADA_STATIC_PAGE_PATHS).sort(), [...expected].sort());
  assertEquals(expected.length, 17);
  for (const path of Object.values(PADA_STATIC_PAGE_PATHS)) {
    assert(path.startsWith("/"), `path ${path} must be absolute`);
  }
});

Deno.test("EVENT_SLUG_RE accepts normal slugs and rejects traversal/injection", () => {
  assert(EVENT_SLUG_RE.test("summer-league-2026"));
  assert(EVENT_SLUG_RE.test("fall_2026"));
  assert(!EVENT_SLUG_RE.test("../etc/passwd"));
  assert(!EVENT_SLUG_RE.test("a/b"));
  assert(!EVENT_SLUG_RE.test("slug?x=1"));
  assert(!EVENT_SLUG_RE.test(""));
  assert(!EVENT_SLUG_RE.test("-leading-dash"));
});
