#!/usr/bin/env node
/**
 * TopScore API probe.
 *
 * Two passes:
 *  1. Documentation pass  - GET /api/help and GET /api/help?endpoint=... for every
 *     documented endpoint. Works fully unauthenticated.
 *  2. Response pass       - calls safe READ-ONLY (GET) endpoints and records the
 *     observed response shape (field names + JSON types + array lengths).
 *     Values are never recorded, so roster/person payloads cannot leak PII.
 *
 * Auth is optional. Set TOPSCORE_ACCESS_TOKEN to probe authenticated endpoints
 * (this is the only way to see /api/persons/me and `my_membership` roles).
 *
 *   TOPSCORE_ACCESS_TOKEN=... node scripts/probe-api.js
 *
 * Output (docs/api/):
 *   endpoints.help.json   raw /api/help listing
 *   endpoint.schemas.json per-endpoint request parameters + field docs
 *   response.shapes.json  observed response shapes per probe
 *   PROBE_SUMMARY.md      human-readable report
 */

const fs = require("fs");
const path = require("path");

// Request paths below already include the `/api` prefix, so normalize the base
// to the origin whether TOPSCORE_BASE_URL is given with or without a trailing /api.
const API = (process.env.TOPSCORE_BASE_URL || "https://pada.usetopscore.com")
  .replace(/\/+$/, "")
  .replace(/\/api$/, "");
const TOKEN = process.env.TOPSCORE_ACCESS_TOKEN || process.env.TOPSCORE_TOKEN || "";
const OUT_DIR = path.join(process.cwd(), "docs", "api");
const CONCURRENCY = 3;
const DOC_DELAY_MS = 120;

const headers = {
  "User-Agent": "TopScore API v1.0.0",
  Accept: "application/json",
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(pathname) {
  const res = await fetch(`${API}${pathname}`, { headers });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  return { status: res.status, body };
}

/** A JSON-structure descriptor: no values, only types (strings carry a class). */
function describe(value, depth = 0) {
  if (depth > 6) return "…";
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (value.length === 0) return "array<empty>";
    const seen = new Map();
    for (const item of value.slice(0, 5)) {
      const d = describe(item, depth + 1);
      seen.set(d, (seen.get(d) || 0) + 1);
    }
    return { "array<": [...seen.entries()].map(([d, n]) => ({ shape: d, sample_count: n })) };
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = describe(v, depth + 1);
    return out;
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return "string:datetime";
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return "string:date";
    if (/^-?\d+$/.test(value)) return "string:numeric";
    return "string";
  }
  return typeof value;
}

function collectKeys(shape, acc = new Set()) {
  if (typeof shape === "string") return acc;
  if (Array.isArray(shape)) {
    for (const item of shape) {
      if (item && item.shape) collectKeys(item.shape, acc);
    }
    return acc;
  }
  for (const [k, v] of Object.entries(shape)) {
    acc.add(k);
    collectKeys(v, acc);
  }
  return acc;
}

/** Deep, de-duplicated key list for a response shape. */
function compactKeys(shape, acc = new Set(), depth = 0) {
  if (depth > 6 || typeof shape === "string") return acc;
  if (Array.isArray(shape)) {
    for (const item of shape) {
      if (item && item.shape) compactKeys(item.shape, acc, depth);
    }
    return acc;
  }
  for (const [k, v] of Object.entries(shape)) {
    acc.add(k);
    compactKeys(v, acc, depth + 1);
  }
  return acc;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function documentationPass() {
  const { status, body } = await getJson("/api/help");
  const rows = Array.isArray(body.result) ? body.result : [];
  const endpoints = [];
  for (const row of rows) {
    if (!row || typeof row.endpoint !== "string") continue;
    for (const method of String(row.method || "").split(",").map((m) => m.trim())) {
      if (!method || method === "OPTIONS") continue;
      endpoints.push({ path: row.endpoint, method, help_url: row.help_url });
    }
  }

  const uniquePaths = [...new Set(endpoints.map((e) => e.path))];
  const schemas = await mapLimit(uniquePaths, CONCURRENCY, async (endpoint) => {
    await sleep(DOC_DELAY_MS);
    try {
      const res = await getJson(`/api/help?endpoint=${encodeURIComponent(endpoint)}`);
      const first = Array.isArray(res.body.result) ? res.body.result[0] : res.body.result;
      return [endpoint, { status: res.status, fields: first?.fields ?? null }];
    } catch (err) {
      return [endpoint, { status: 0, error: String(err && err.message ? err.message : err) }];
    }
  });

  return {
    status,
    endpoints,
    schemas: Object.fromEntries(schemas),
  };
}

async function probeResponsePass() {
  const probes = [];

  async function probe(name, pathname) {
    try {
      const { status, body } = await getJson(pathname);
      probes.push({
        name,
        request: { method: "GET", path: pathname, authenticated: TOKEN.length > 0 },
        status,
        api_status: body && typeof body === "object" ? body.status : undefined,
        count: body && typeof body === "object" ? body.count : undefined,
        error: body && Array.isArray(body.errors) && body.errors.length
          ? body.errors.map((e) => ({ message: e && e.message, field: e && e.field })).slice(0, 3)
          : undefined,
        shape: body && typeof body === "object" ? describe(body) : undefined,
      });
      return { status, body };
    } catch (err) {
      probes.push({
        name,
        request: { method: "GET", path: pathname, authenticated: TOKEN.length > 0 },
        status: 0,
        error: String(err && err.message ? err.message : err),
      });
      return null;
    }
  }

  const events = await probe("events (first page)", "/api/events?per_page=3");
  const eventId = events?.body?.result?.[0]?.id;

  await probe(
    "events (first page, embedded Divisions)",
    "/api/events?per_page=3&fields%5B%5D=Divisions",
  );
  await probe("events (single by query param)", eventId != null ? `/api/events?id=${eventId}` : "/api/events?id=1");
  await probe("events (single by path — expected 404)", eventId != null ? `/api/events/${eventId}` : "/api/events/1");
  await probe("events (embedded Divisions)", eventId != null ? `/api/events?id=${eventId}&fields%5B%5D=Divisions` : "/api/events?id=1&fields%5B%5D=Divisions");
  await probe("events (singular Division — expected 403)", eventId != null ? `/api/events?id=${eventId}&fields%5B%5D=Division` : "/api/events?id=1&fields%5B%5D=Division");
  await probe("events (embedded Location)", eventId != null ? `/api/events?id=${eventId}&fields%5B%5D=Location` : "/api/events?id=1&fields%5B%5D=Location");
  await probe("event final standings", eventId != null ? `/api/events/final_standings?event_id=${eventId}` : "/api/events/final_standings");
  await probe("divisions", eventId != null ? `/api/divisions?event_id=${eventId}` : "/api/divisions");
  const teams = await probe("teams for event", eventId != null ? `/api/teams?event_id=${eventId}` : "/api/teams?event_id=1");
  const teamId = teams?.body?.result?.[0]?.id;
  await probe("teams without params (expected 400)", "/api/teams");
  await probe("team show", teamId != null ? `/api/teams/show?id=${teamId}` : "/api/teams/show?id=1");
  const games = await probe("games for event", eventId != null ? `/api/games?event_id=${eventId}` : "/api/games?event_id=1");
  const gameId = games?.body?.result?.[0]?.id;
  await probe("game show", gameId != null ? `/api/games/show?id=${gameId}` : "/api/games/show?id=1");
  await probe("games filter variables", eventId != null ? `/api/games/filter_variables?event_id=${eventId}` : "/api/games/filter_variables");
  await probe("game appearances", gameId != null ? `/api/game_appearances?game_id=${gameId}` : "/api/game_appearances?game_id=1");
  await probe(
    "persons (team + event — roster)",
    teamId != null && eventId != null ? `/api/persons?team_id=${teamId}&event_id=${eventId}&per_page=3` : "/api/persons?per_page=3",
  );
  await probe(
    "persons (team + event, role=captain)",
    teamId != null && eventId != null ? `/api/persons?team_id=${teamId}&event_id=${eventId}&role=captain&per_page=3` : "/api/persons?role=captain&per_page=3",
  );
  await probe(
    "persons (team + event, role=player)",
    teamId != null && eventId != null ? `/api/persons?team_id=${teamId}&event_id=${eventId}&role=player&per_page=3` : "/api/persons?role=player&per_page=3",
  );
  await probe("persons (event only — rows filtered)", eventId != null ? `/api/persons?event_id=${eventId}&per_page=3` : "/api/persons?per_page=3");
  await probe(
    "team show (embedded Roster — expected 403)",
    teamId != null ? `/api/teams/show?id=${teamId}&fields%5B%5D=Roster` : "/api/teams/show?id=1&fields%5B%5D=Roster",
  );
  await probe("current user (/api/persons/me)", "/api/persons/me");
  await probe("auth test (/api/me)", "/api/me");
  await probe("fields for event", eventId != null ? `/api/fields?event_id=${eventId}` : "/api/fields");
  const fields = await probe("subfields", "/api/subfields?field_id=1");
  const fieldId = fields?.body?.result?.[0]?.id;
  if (fieldId != null) await probe("subfields (real field id)", `/api/subfields?field_id=${fieldId}`);
  await probe("tags", "/api/tags");
  await probe("schedule (expected 404)", eventId != null ? `/api/schedule?event_id=${eventId}` : "/api/schedule");
  await probe("person by path (expected 404)", "/api/persons/1");
  await probe("team by path (expected 404)", "/api/teams/1");
  await probe("registrations", eventId != null ? `/api/registrations?event_id=${eventId}&per_page=3` : "/api/registrations?per_page=3");
  await probe("memberships", "/api/memberships");
  await probe("event series show", "/api/event_series/show");
  await probe("surveys", "/api/surveys");
  await probe("session days", "/api/session_days");
  await probe("subscriptions", "/api/subscriptions");

  return probes;
}

/**
 * Calls every documented GET endpoint with no query parameters, so the map can
 * record which endpoints answer anonymously and what each one demands instead.
 */
async function getSweep(doc) {
  const paths = [...new Set(doc.endpoints.filter((e) => e.method === "GET").map((e) => e.path))];
  return mapLimit(paths, 2, async (pathname) => {
    await sleep(60);
    try {
      const { status, body } = await getJson(pathname);
      const errors = Array.isArray(body?.errors)
        ? body.errors.slice(0, 2).map((e) => [e?.field, e?.message].filter(Boolean).join(": "))
        : [];
      return [pathname, {
        status,
        api_status: body?.status,
        count: body?.count,
        errors,
        keys: body ? [...compactKeys(describe(body))].sort() : [],
      }];
    } catch (err) {
      return [pathname, { status: 0, error: String(err && err.message ? err.message : err) }];
    }
  }).then((rows) => Object.fromEntries(rows));
}

function buildEndpointMap(doc, sweep) {
  const params = (pathname) => {
    const fields = doc.schemas[pathname]?.fields;
    if (!fields || typeof fields !== "object") return [];
    return Object.keys(fields);
  };

  const describeStatus = (method, pathname) => {
    if (method !== "GET") return "— (not probed)";
    const row = sweep[pathname];
    if (!row) return "—";
    if (row.status === 200) return "200";
    const detail = row.errors && row.errors.length ? ` (${row.errors.join("; ")})` : "";
    return `${row.status}${detail}`;
  };

  const lines = [];
  lines.push("# TopScore API — endpoint map");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");
  lines.push("Every endpoint in `GET /api/help` (140 method/path pairs).");
  lines.push("“Anonymous” is the status of a bare `GET` with no token or parameters —");
  lines.push("it is a permission signal, not proof the endpoint is unusable when a");
  lines.push("token or the required parameters are supplied.");
  lines.push("");

  for (const method of ["GET", "POST"]) {
    const rows = doc.endpoints.filter((e) => e.method === method);
    lines.push(`## ${method} (${rows.length})`);
    lines.push("");
    lines.push("| Endpoint | Parameters | Anonymous |");
    lines.push("|----------|-----------|-----------|");
    for (const row of rows) {
      const names = params(row.path);
      const summary = names.length > 12 ? `${names.slice(0, 12).join(", ")}, +${names.length - 12}` : names.join(", ");
      lines.push(`| \`${row.path}\` | ${summary || "—"} | ${describeStatus(method, row.path)} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function buildSummary(doc, probes) {
  const byStatus = new Map();
  for (const p of probes) byStatus.set(p.status, (byStatus.get(p.status) || 0) + 1);

  const lines = [];
  lines.push("# TopScore API — live probe summary");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Base URL: \`${API}\``);
  lines.push(`Authenticated: ${TOKEN ? "yes (TOPSCORE_ACCESS_TOKEN set)" : "no — public endpoints only"}`);
  lines.push("");
  lines.push(`Documented endpoints: **${new Set(doc.endpoints.map((e) => `${e.method} ${e.path}`)).size}** (method + path pairs)`);
  lines.push("");
  lines.push("## Probe results");
  lines.push("");
  lines.push("| # | Probe | Method + path | HTTP | API status | count |");
  lines.push("|---|-------|---------------|------|-----------|-------|");
  probes.forEach((p, i) => {
    lines.push(
      `| ${i + 1} | ${p.name} | \`${p.request.method} ${p.request.path}\` | ${p.status} | ${p.api_status ?? "—"} | ${p.count ?? "—"} |`,
    );
  });
  lines.push("");
  lines.push("Status histogram: " + [...byStatus.entries()].map(([s, n]) => `${s}×${n}`).join(", "));
  lines.push("");
  lines.push("## Errors observed");
  lines.push("");
  const errored = probes.filter((p) => p.error);
  if (errored.length === 0) lines.push("_None._");
  for (const p of errored) {
    const messages = p.error.map((e) => (e.field ? `${e.message} (field: ${e.field})` : e.message)).join("; ");
    lines.push(`- \`${p.request.path}\` → ${p.status}: ${messages}`);
  }
  lines.push("");
  lines.push("## Observed response fields");
  lines.push("");
  lines.push("Aggregated from every successful probe (nested keys are flattened, values omitted).");
  lines.push("");
  lines.push("| Probe | Fields |");
  lines.push("|-------|--------|");
  for (const p of probes) {
    if (!p.shape) continue;
    const keys = [...compactKeys(p.shape)].sort();
    lines.push(`| ${p.name} | ${keys.map((k) => `\`${k}\``).join(", ") || "—"} |`);
  }
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  lines.push("- Response shapes are recorded as types only; no field values are stored, so no personal data is written.");
  lines.push("- Authenticated rows are required for `/api/persons/me`, `role`/`my_membership` fields, and roster payloads. Re-run with `TOPSCORE_ACCESS_TOKEN` set to capture them.");
  return lines.join("\n");
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log(`Probing ${API} (authenticated: ${TOKEN ? "yes" : "no"})`);
  const doc = await documentationPass();
  console.log(`Documented endpoints: ${doc.endpoints.length}`);

  const probes = await probeResponsePass();
  console.log(`Response probes: ${probes.length}`);

  const sweep = await getSweep(doc);
  console.log(`GET endpoints swept: ${Object.keys(sweep).length}`);

  const keyMap = {};
  for (const p of probes) {
    if (p.shape) keyMap[p.name] = [...compactKeys(p.shape)].sort();
  }

  fs.writeFileSync(path.join(OUT_DIR, "endpoints.help.json"), JSON.stringify(doc, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "endpoint.schemas.json"), JSON.stringify(doc.schemas, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "response.shapes.json"), JSON.stringify(probes, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "response.keys.json"), JSON.stringify(keyMap, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "get.sweep.json"), JSON.stringify(sweep, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "PROBE_SUMMARY.md"), buildSummary(doc, probes));
  fs.writeFileSync(path.join(OUT_DIR, "ENDPOINTS.md"), buildEndpointMap(doc, sweep));

  const allKeys = new Set();
  for (const p of probes) collectKeys(p.shape, allKeys);
  console.log(`Distinct response keys observed: ${allKeys.size}`);
  console.log(`Wrote ${path.relative(process.cwd(), OUT_DIR)}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
