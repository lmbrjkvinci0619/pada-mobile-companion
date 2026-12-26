// Server-side pada.org extraction + HTML sanitization (plan §7.1/§7.4).
//
// Ported from the client's `services/api/eventContent.ts` + the WebView
// content script in `components/ui/InAppBrowser.tsx`, hardened with a strict
// tag/attribute allowlist, URL absolutization, and removal of active content.
// Fixture-tested in `_shared/__tests__/padaExtract.test.ts`.

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  eacute: "é",
  egrave: "è",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named ?? match;
  });
}

const ALLOWED_TAGS = new Set([
  "p", "br", "div", "span", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "a", "strong", "em", "b", "i", "u", "s", "small",
  "blockquote", "img", "figure", "figcaption", "table", "thead", "tbody",
  "tfoot", "tr", "th", "td", "hr", "code", "pre", "sup", "sub", "dl", "dt", "dd",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

const DROP_CONTENT_TAGS = [
  "script", "style", "svg", "iframe", "object", "embed", "noscript", "template",
  "form", "select", "textarea", "button", "canvas", "audio", "video", "math",
];

const ALLOWED_ATTRS = new Set(["href", "src", "alt", "title", "colspan", "rowspan", "width", "height"]);

const MAX_HTML_LENGTH = 200_000;
const MAX_REGION_LENGTH = 600_000;
const MAX_TEXT_LENGTH = 8000;

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<head[\s\S]*?<\/head>/gi, " ")
      .replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|section|blockquote)>/gi, "\n\n")
      .replace(/<\/(li|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

export function sanitizeUrl(value: string, baseUrl: string, allowMailto: boolean): string | null {
  const decoded = decodeEntities(value).trim();
  if (!decoded) return null;
  if (/^(javascript|data|vbscript|file):/i.test(decoded)) return null;
  if (allowMailto && /^mailto:/i.test(decoded)) return decoded;
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded)) {
    try {
      const url = new URL(decoded);
      return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(decoded, baseUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function findTagEnd(html: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

interface ParsedTag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Array<[string, string]>;
}

function parseTag(raw: string): ParsedTag | null {
  let body = raw.trim();
  if (!body) return null;
  let closing = false;
  let selfClosing = false;
  if (body.startsWith("/")) {
    closing = true;
    body = body.slice(1).trim();
  }
  if (body.endsWith("/")) {
    selfClosing = true;
    body = body.slice(0, -1).trim();
  }
  const nameMatch = body.match(/^([a-zA-Z][a-zA-Z0-9]*)/);
  if (!nameMatch) return null;
  const name = nameMatch[1].toLowerCase();
  const attrPart = body.slice(nameMatch[0].length);
  const attrs: Array<[string, string]> = [];
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrPart)) !== null) {
    const key = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    attrs.push([key, value]);
  }
  return { name, closing, selfClosing, attrs };
}

function stripDroppedContent(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of DROP_CONTENT_TAGS) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    for (let pass = 0; pass < 3; pass++) {
      const next = out.replace(paired, "");
      if (next === out) break;
      out = next;
    }
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/>`, "gi"), "");
    // Unclosed dropped tag: drop from the opening tag to the end of the input.
    out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*$`, "i"), "");
    out = out.replace(new RegExp(`<\\/${tag}\\s*>`, "gi"), "");
  }
  return out;
}

/**
 * Allowlist sanitizer: keeps only safe structural tags/attributes, resolves
 * relative URLs against `baseUrl`, and drops scripts/styles/handlers/forms.
 */
export function sanitizeHtml(input: string, baseUrl: string): string {
  if (!input) return "";
  const html = stripDroppedContent(input.slice(0, MAX_REGION_LENGTH));
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const gt = html.indexOf(">", lt);
      if (gt < 0) break;
      i = gt + 1;
      continue;
    }
    const gt = findTagEnd(html, lt + 1);
    if (gt < 0) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    const raw = html.slice(lt + 1, gt);
    const parsed = parseTag(raw);
    if (!parsed) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }
    i = gt + 1;
    const { name, closing, selfClosing, attrs } = parsed;
    if (!ALLOWED_TAGS.has(name)) continue;
    if (closing) {
      if (!VOID_TAGS.has(name)) out += `</${name}>`;
      continue;
    }
    let tag = `<${name}`;
    for (const [key, value] of attrs) {
      if (!ALLOWED_ATTRS.has(key)) continue;
      if (key === "href") {
        const url = sanitizeUrl(value, baseUrl, true);
        if (url) tag += ` href="${url.replace(/"/g, "&quot;")}" rel="noopener noreferrer"`;
      } else if (key === "src") {
        const url = sanitizeUrl(value, baseUrl, false);
        if (url) tag += ` src="${url.replace(/"/g, "&quot;")}"`;
      } else if (key === "width" || key === "height" || key === "colspan" || key === "rowspan") {
        if (/^\d{1,4}%?$/.test(value.trim())) tag += ` ${key}="${value.trim()}"`;
      } else {
        tag += ` ${key}="${value.replace(/"/g, "&quot;")}"`;
      }
    }
    tag += ">";
    out += tag;
    if (VOID_TAGS.has(name) || selfClosing) continue;
  }
  return out.replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_HTML_LENGTH);
}

function extractInner(html: string, openStart: number, tagName: string, openTagLength: number): string | null {
  const tag = tagName.toLowerCase();
  const innerStart = openStart + openTagLength;
  const tagRe = /<(\/)?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>/g;
  tagRe.lastIndex = innerStart;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const closing = Boolean(m[1]);
    const name = m[2].toLowerCase();
    const selfClosing = m[3] === "/";
    if (name !== tag) continue;
    if (closing) {
      depth--;
      if (depth === 0) return html.slice(innerStart, m.index);
    } else if (!selfClosing && !VOID_TAGS.has(name)) {
      depth++;
    }
  }
  return null;
}

const CORE_SELECTORS: RegExp[] = [
  /<([a-z][a-z0-9]*)\b[^>]*class\s*=\s*["'][^"']*\bmain-content-inner\b[^"']*["'][^>]*>/i,
  /<([a-z][a-z0-9]*)\b[^>]*class\s*=\s*["'][^"']*\bmain-content\b[^"']*["'][^>]*>/i,
  /<([a-z][a-z0-9]*)\b[^>]*\bid\s*=\s*["']content["'][^>]*>/i,
  /<(main)\b[^>]*>/i,
];

export function extractTitle(html: string): string | null {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const title = decodeEntities(titleMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (title) return title.slice(0, 200);
  }
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const title = htmlToText(h1[1]).replace(/\s+/g, " ").trim();
    if (title) return title.slice(0, 200);
  }
  return null;
}

/**
 * Extracts the main content column of a pada.org page and returns sanitized
 * HTML plus its plain text. Falls back to the sanitized `<main>` (or body) when
 * no known container class is present.
 */
export function extractMainContent(html: string, baseUrl: string): { title: string | null; contentHtml: string; text: string } {
  const title = extractTitle(html);
  for (const selector of CORE_SELECTORS) {
    const match = html.match(selector);
    if (!match || match.index === undefined) continue;
    const inner = extractInner(html, match.index, match[1], match[0].length);
    if (!inner) continue;
    const contentHtml = sanitizeHtml(inner, baseUrl);
    if (contentHtml.length > 0) {
      return { title, contentHtml, text: htmlToText(contentHtml) };
    }
  }
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const contentHtml = sanitizeHtml(bodyMatch ? bodyMatch[1] : html, baseUrl);
  return { title, contentHtml, text: htmlToText(contentHtml) };
}

/**
 * Extracts the event description CMS area (`cms-area-<id>-event_summary`) from
 * a pada.org event page, sanitized and with absolute URLs.
 */
export function extractEventSummaryHtml(html: string, baseUrl: string): { contentHtml: string; text: string } | null {
  const startMatch = html.match(/id="cms-area-\d+-event_summary"/);
  if (!startMatch || startMatch.index == null) return null;
  const openTagStart = html.lastIndexOf("<", startMatch.index);
  if (openTagStart < 0) return null;
  const openTagEnd = findTagEnd(html, startMatch.index);
  if (openTagEnd < 0) return null;
  const regionStart = openTagEnd + 1;
  const rest = html.slice(regionStart, regionStart + MAX_REGION_LENGTH);
  let end = rest.length;
  for (const marker of ['<div id="cms-area-', "</main>", "<footer", "<script"]) {
    const idx = rest.indexOf(marker, 10);
    if (idx > 0 && idx < end) end = idx;
  }
  const raw = rest.slice(0, end);
  const contentHtml = sanitizeHtml(raw, baseUrl);
  const text = htmlToText(contentHtml);
  if (!text || contentHtml.length === 0) return null;
  return { contentHtml, text };
}

export const PADA_STATIC_PAGE_PATHS: Record<string, string> = {
  about: "/history-mission-core-values",
  "new-to-pada": "/new-to-pada",
  youth: "/youth",
  rules: "/rules",
  resources: "/resources",
  fields: "/fields",
  "spirit-reporting": "/spirit-reporting",
  "captains-packet": "/captains-packet",
  posts: "/p/site/pada/limit/12/include_posts_made_by_users/1/include_event_posts/1/include_network_posts/1/include_team_posts/",
  "pada-hall-of-fame": "/pada-hall-of-fame",
  "volunteering-for-pada": "/volunteering-for-pada",
  scholarships: "/scholarships",
  community: "/community",
  financials: "/about/documents/financials",
  "philly-leagues": "/philly-leagues",
  "satellite-leagues": "/satellite-leagues",
  "pada-event-calendar": "/pada-event-calendar",
};

export const EVENT_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,120}$/;
