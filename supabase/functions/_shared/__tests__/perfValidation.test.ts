import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  MAX_BATCH,
  sanitizeAttrs,
  validateBatch,
  validateEvent,
} from "../perfValidation.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const INSTALL = "11111111-2222-4333-8444-555555555555";
const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    occurred_at: new Date(NOW - 1000).toISOString(),
    install_id: INSTALL,
    session_id: SESSION,
    app_version: "1.2.3",
    build_variant: "preview",
    platform: "android",
    metric: "screen.fresh",
    route: "/games/[id]",
    duration_ms: 123.4,
    attrs: { phase: "auth", ok: true },
    ...overrides,
  };
}

Deno.test("valid events are normalized into insertable rows", () => {
  const row = validateEvent(
    event({ install_id: INSTALL.toUpperCase(), duration_ms: 123.6 }),
    NOW,
  );
  assert(row);
  assertEquals(row.install_id, INSTALL);
  assertEquals(row.session_id, SESSION);
  assertEquals(row.occurred_at, new Date(NOW - 1000).toISOString());
  assertEquals(row.duration_ms, 124);
  assertEquals(row.route, "/games/[id]");
  assertEquals(row.attrs, { phase: "auth", ok: true });
});

Deno.test("unknown metrics, malformed ids and invalid enums are rejected", () => {
  assertEquals(validateEvent(event({ metric: "made_up" }), NOW), null);
  assertEquals(validateEvent(event({ install_id: "not-a-uuid" }), NOW), null);
  assertEquals(validateEvent(event({ session_id: 42 }), NOW), null);
  assertEquals(validateEvent(event({ app_version: "   " }), NOW), null);
  assertEquals(validateEvent(event({ build_variant: "staging" }), NOW), null);
  assertEquals(validateEvent(event({ platform: "web" }), NOW), null);
  assertEquals(validateEvent(event({ occurred_at: "not-a-date" }), NOW), null);
  assertEquals(validateEvent(null, NOW), null);
  assertEquals(validateEvent("event", NOW), null);
});

Deno.test("clock skew beyond 7 days and non-canonical routes are rejected", () => {
  const eightDaysAgo = new Date(NOW - 8 * 24 * 60 * 60 * 1000).toISOString();
  assertEquals(validateEvent(event({ occurred_at: eightDaysAgo }), NOW), null);

  assertEquals(validateEvent(event({ route: "/games/123" }), NOW)?.route, "/games/123");
  assertEquals(validateEvent(event({ route: "games/123" }), NOW), null);
  assertEquals(validateEvent(event({ route: "/games/123?tab=x" }), NOW), null);
  assertEquals(validateEvent(event({ route: "/games/<script>" }), NOW), null);
  assertEquals(validateEvent(event({ route: `/${"a".repeat(121)}` }), NOW), null);
  assertEquals(validateEvent(event({ route: null }), NOW)?.route, null);
});

Deno.test("durations are bounded to 0..600000 ms", () => {
  assertEquals(validateEvent(event({ duration_ms: 0 }), NOW)?.duration_ms, 0);
  assertEquals(validateEvent(event({ duration_ms: 600000 }), NOW)?.duration_ms, 600000);
  assertEquals(validateEvent(event({ duration_ms: -1 }), NOW), null);
  assertEquals(validateEvent(event({ duration_ms: 600001 }), NOW), null);
  assertEquals(validateEvent(event({ duration_ms: Number.NaN }), NOW), null);
  assertEquals(validateEvent(event({ duration_ms: null }), NOW)?.duration_ms, null);
});

Deno.test("sanitizeAttrs drops PII, secrets, bad keys and oversized payloads", () => {
  const attrs = sanitizeAttrs({
    phase: "auth",
    count: 2,
    ok: true,
    none: null,
    email: "player@pada.org",
    contact: "reach player@pada.org",
    auth: "Bearer abc",
    token: "token=abc",
    long: "x".repeat(161),
    "bad key": "nope",
    nested: { a: 1 },
    NaN: Number.NaN,
  });
  assertEquals(attrs, { phase: "auth", count: 2, ok: true, none: null });

  assertEquals(sanitizeAttrs(undefined), {});
  assertEquals(sanitizeAttrs("nope"), null);

  const many: Record<string, number> = {};
  for (let i = 0; i < 30; i++) many[`k${i}`] = i;
  assertEquals(Object.keys(sanitizeAttrs(many) ?? {}).length, 20);

  const huge: Record<string, string> = {};
  for (let i = 0; i < 20; i++) huge[`k${i}`] = "y".repeat(150);
  // 20 * ~155 bytes exceeds the 1800-byte cap: the whole attrs object is rejected.
  assertEquals(sanitizeAttrs(huge), null);
  assertEquals(validateEvent(event({ attrs: huge }), NOW), null);
});

Deno.test("validateBatch skips invalid items and caps the batch at 50", () => {
  const valid = Array.from({ length: MAX_BATCH + 10 }, () => event());
  const mixed = [event(), event({ metric: "bogus" }), null, event({ platform: "web" })];
  assertEquals(validateBatch({ events: mixed }, NOW).length, 1);
  assertEquals(validateBatch({ events: valid }, NOW).length, MAX_BATCH);
  assertEquals(validateBatch({ events: "nope" }, NOW).length, 0);
  assertEquals(validateBatch(null, NOW).length, 0);
});
