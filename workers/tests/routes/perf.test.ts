import { describe, expect, it } from "vitest";
import { handlePerfLog } from "../../src/routes/perf.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonRequest, testContext } from "../helpers/d1.ts";

const INSTALL = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";

function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    metric: "screen.first_content",
    install_id: INSTALL,
    session_id: SESSION,
    app_version: "1.0.0",
    build_variant: "production",
    platform: "ios",
    occurred_at: new Date().toISOString(),
    route: "/home",
    duration_ms: 123.4,
    attrs: { phase: "first", ok: true },
    ...overrides,
  };
}

function req(body: unknown, ip = "10.0.0.1"): Request {
  return jsonRequest("https://api.test/v1/perf-log", body, { "cf-connecting-ip": ip });
}

describe("perf-log route", () => {
  it("stores valid events and drops invalid ones", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;

    const res = await handlePerfLog(
      req({
        events: [
          event(),
          event({ metric: "evil.metric" }),
          event({ install_id: "not-a-uuid" }),
        ],
      }),
      env,
      testContext(),
    );
    expect(res.status).toBe(204);

    const rows = await db
      .prepare("SELECT metric, route, duration_ms, attrs FROM perf_events")
      .all<{ metric: string; route: string; duration_ms: number; attrs: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].metric).toBe("screen.first_content");
    expect(rows.results[0].route).toBe("/home");
    expect(rows.results[0].duration_ms).toBe(123);
    expect(JSON.parse(rows.results[0].attrs)).toEqual({ phase: "first", ok: true });
  });

  it("returns 204 for an empty or all-invalid batch", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const res = await handlePerfLog(req({ events: [{}] }, "10.0.0.2"), env, testContext());
    expect(res.status).toBe(204);
    const count = await db.prepare("SELECT COUNT(*) AS n FROM perf_events").first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it("rejects malformed bodies, oversized batches, and wrong methods", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();

    const malformed = await handlePerfLog(req({ nope: true }, "10.0.0.3"), env, ctx);
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "Expected { events: [...] }" });

    const tooMany = await handlePerfLog(
      req({ events: Array.from({ length: 51 }, () => event()) }, "10.0.0.4"),
      env,
      ctx,
    );
    expect(tooMany.status).toBe(413);
    expect(await tooMany.json()).toEqual({ error: "Batch exceeds 50 events" });

    const getReq = new Request("https://api.test/v1/perf-log", { method: "GET" });
    const wrongMethod = await handlePerfLog(getReq, env, ctx);
    expect(wrongMethod.status).toBe(405);
  });
});
