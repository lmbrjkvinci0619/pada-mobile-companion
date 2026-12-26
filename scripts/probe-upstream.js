#!/usr/bin/env node
/**
 * Upstream probe (performance plan §5.2) — one-off, read-only.
 *
 * Records, for every endpoint the app uses, the timings and headers the
 * Phase 2 tuning depends on:
 *   - total ms and payload bytes (with and without optional fields[])
 *   - content-encoding / content-length / etag / last-modified / cache-control
 *   - whether shared endpoints accept a client-credentials ("app") token
 *     minted server-style (the token itself is never printed or saved)
 *   - cold vs warm edge invocation latency (Worker when API_URL + API_KEY
 *     are set; legacy Supabase env remaining supported as fallback)
 *
 * Usage:
 *   TOPSCORE_ACCESS_TOKEN=… node scripts/probe-upstream.js
 *   TOPSCORE_ACCESS_TOKEN=… TOPSCORE_CLIENT_ID=… TOPSCORE_CLIENT_SECRET=… \
 *   API_URL=https://pada-api.<subdomain>.workers.dev API_KEY=… node scripts/probe-upstream.js
 *   # legacy rollback target:
 *   TOPSCORE_ACCESS_TOKEN=… SUPABASE_URL=https://… SUPABASE_ANON_KEY=… node scripts/probe-upstream.js
 *
 * Output is a markdown table on stdout, ready to paste into
 * docs/performance-baseline.md. Secrets are only read from the environment
 * and never included in the output.
 */

const API = (process.env.TOPSCORE_BASE_URL || "https://pada.usetopscore.com")
  .replace(/\/+$/, "")
  .replace(/\/api$/, "");
const USER_TOKEN = process.env.TOPSCORE_ACCESS_TOKEN || process.env.TOPSCORE_TOKEN || "";
const CLIENT_ID = process.env.TOPSCORE_CLIENT_ID || "";
const CLIENT_SECRET = process.env.TOPSCORE_CLIENT_SECRET || "";
const API_URL = (process.env.API_URL || process.env.EXPO_PUBLIC_API_URL || "").replace(/\/+$/, "");
const API_KEY = process.env.API_KEY || process.env.EXPO_PUBLIC_API_KEY || "";
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";

const PERSON_ID = process.env.PROBE_PERSON_ID || "";
const EVENT_SLUG = process.env.PROBE_EVENT_SLUG || "";
const GAME_ID = process.env.PROBE_GAME_ID || "";
const EVENT_ID = process.env.PROBE_EVENT_ID || "";
const TEAM_ID = process.env.PROBE_TEAM_ID || "";

const INTERESTING_HEADERS = [
  "content-encoding",
  "content-length",
  "etag",
  "last-modified",
  "cache-control",
];

function bearer(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function timeRequest(label, url, options = {}) {
  const startedAt = Date.now();
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        "User-Agent": "TopScore API v1.0.0",
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    const ms = Date.now() - startedAt;
    const headers = {};
    for (const name of INTERESTING_HEADERS) {
      const value = res.headers.get(name);
      if (value !== null) headers[name] = name === "etag" ? "<present>" : value;
    }
    let rows = 0;
    try {
      const body = JSON.parse(text);
      rows = Array.isArray(body?.result) ? body.result.length : body?.result ? 1 : 0;
    } catch {
      // Non-JSON body: rows stays 0.
    }
    return {
      label,
      ok: res.ok,
      status: res.status,
      ms,
      bytes: Buffer.byteLength(text),
      rows,
      headers,
    };
  } catch (err) {
    return {
      label,
      ok: false,
      status: 0,
      ms: Date.now() - startedAt,
      bytes: 0,
      rows: 0,
      headers: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function repeat(label, url, options = {}, runs = 2) {
  const results = [];
  for (let i = 0; i < runs; i++) {
    const result = await timeRequest(label, url, options);
    results.push({ ...result, run: i === 0 ? "cold" : "warm" });
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return results;
}

/** Run a (url, options) pair once without fields[] and once with them. */
async function probePair(label, baseParams, fields, options) {
  const plain = await repeat(`${label}`, `${API}${baseParams}`, options);
  const withFields = fields
    ? await repeat(`${label} +fields`, `${API}${baseParams}&${fields}`, options)
    : [];
  return [...plain, ...withFields];
}

async function mintClientCredentialsToken() {
  if (!CLIENT_ID || !CLIENT_SECRET) return null;
  const startedAt = Date.now();
  try {
    const res = await fetch(`${API}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "TopScore API v1.0.0",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }),
    });
    const body = await res.json();
    if (!res.ok || !body.access_token) {
      console.error(`client-credentials grant failed: HTTP ${res.status}`);
      return null;
    }
    console.error(
      `client-credentials token minted in ${Date.now() - startedAt} ms (value withheld)`,
    );
    return body.access_token;
  } catch (err) {
    console.error(`client-credentials grant error: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

function resolveBackend() {
  if (API_URL && API_KEY) {
    return {
      name: "Cloudflare Worker",
      url: (fn) => `${API_URL}/v1/${fn}`,
      key: API_KEY,
    };
  }
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    return {
      name: "Supabase (legacy rollback)",
      url: (fn) => `${SUPABASE_URL}/functions/v1/${fn}`,
      key: SUPABASE_ANON_KEY,
    };
  }
  return null;
}

function edgeRequest(key, body) {
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
      apikey: key,
    },
    body: JSON.stringify(body),
  };
}

async function probeEdge() {
  const backend = resolveBackend();
  if (!backend) {
    console.log("\nAPI_URL + API_KEY (or legacy Supabase env) not set — skipping backend cold/warm probes.");
    return;
  }
  const targets = [
    ["list-announcements", { topscoreToken: USER_TOKEN, limit: 20 }],
  ];
  if (EVENT_ID) targets.push(["user-capabilities", { topscoreToken: USER_TOKEN, eventId: EVENT_ID }]);
  console.log(`\n## Backend cold vs warm (${backend.name}; p = cold first call, then warm)`);
  console.log("| function | run | ms | status |");
  console.log("| --- | --- | --- | --- |");
  for (const [fn, body] of targets) {
    for (let run = 0; run < 3; run++) {
      const result = await timeRequest(
        fn,
        backend.url(fn),
        edgeRequest(backend.key, body),
      );
      console.log(`| ${fn} | ${run === 0 ? "cold" : "warm"} | ${result.ms} | ${result.status} |`);
    }
  }
}

async function main() {
  if (!USER_TOKEN) {
    console.error("TOPSCORE_ACCESS_TOKEN is required (user-scoped shapes need it).");
    process.exit(1);
  }
  const appToken = await mintClientCredentialsToken();
  const userAuth = bearer(USER_TOKEN);

  const results = [];

  console.log("# Upstream probe (§5.2)");
  console.log(`\nBase: \`${API}\` · ${new Date().toISOString()}`);
  console.log("Two runs per request (cold, warm). ETag values withheld.");

  // Shared reads: try both tokens so Phase 2 knows whether a server-minted
  // client-credentials token can serve shared caches.
  const sharedBase = [
    ["/api/events?start=current&per_page=50", "&fields[]=Location&fields[]=Divisions&fields[]=Tags"],
    ["/api/events?start=future&per_page=50", "&fields[]=Location"],
  ];
  for (const [base, fields] of sharedBase) {
    results.push(...(await probePair(`user ${base}`, base, fields.slice(1), { headers: userAuth })));
    if (appToken) {
      results.push(...(await probePair(`app ${base}`, base, fields.slice(1), { headers: bearer(appToken) })));
    }
  }

  if (EVENT_ID) {
    results.push(...(await probePair(
      `user /api/events?id=${EVENT_ID}`,
      `/api/events?id=${EVENT_ID}`,
      "fields[]=Location&fields[]=Divisions&fields[]=Tags",
      { headers: userAuth },
    )));
  }

  if (PERSON_ID) {
    const games = `/api/games?person_id=${PERSON_ID}&min_date=2026-07-01&max_date=2026-12-31&per_page=100`;
    results.push(...(await probePair(
      "user games (6 mo, 100/page)",
      games,
      "fields[]=Location",
      { headers: userAuth },
    )));
    results.push(...(await probePair(
      "user teams (100/page)",
      `/api/teams?person_id=${PERSON_ID}&per_page=100`,
      null,
      { headers: userAuth },
    )));
  }

  if (GAME_ID) {
    results.push(...(await probePair(
      "user /api/games?id (single)",
      `/api/games?id=${GAME_ID}`,
      "fields[]=Location",
      { headers: userAuth },
    )));
    results.push(...(await probePair(
      "user /api/game_appearances",
      `/api/game_appearances?game_id=${GAME_ID}&per_page=100`,
      null,
      { headers: userAuth },
    )));
  }

  if (TEAM_ID) {
    results.push(...(await probePair(
      "user team roster",
      `/api/teams/${TEAM_ID}/roster?per_page=100`,
      null,
      { headers: userAuth },
    )));
  }

  results.push(...(await probePair(
    "user /api/event_fields",
    "/api/event_fields?per_page=100",
    null,
    { headers: userAuth },
  )));

  console.log("\n## TopScore timings");
  console.log("| request | run | status | ms | bytes | rows | encoding | cache-control |");
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of results) {
    console.log(
      `| \`${r.label}\` | ${r.run} | ${r.status} | ${r.ms} | ${r.bytes} | ${r.rows} | ${r.headers["content-encoding"] ?? "-"} | ${r.headers["cache-control"] ?? "-"} |`,
    );
  }

  const etags = results.filter((r) => r.headers.etag);
  console.log(
    `\nETag support: ${etags.length ? `${etags.length}/${results.length} responses carry ETag` : "none observed"}`,
  );

  await probeEdge();
  console.log("\nPaste this output into `docs/performance-baseline.md` (§ Upstream probe).");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
