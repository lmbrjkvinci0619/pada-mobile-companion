import { beforeEach, describe, expect, it } from "vitest";
import { setRuntimeForTests } from "../../src/shared/runtime.ts";
import {
  bodyContainsLiveWindowGame,
  cacheKeyFor,
  canonicalParamsHash,
  isLiveWindowGame,
  resolveCaller,
  resolveResource,
  startMsOfRow,
  TTL,
} from "../../src/shared/topscore.ts";
import { jsonBody, mockFetch } from "../helpers/d1.ts";

describe("topscore resource allowlist", () => {
  it("rejects internal-only resources", () => {
    expect(resolveResource("home.bootstrap", {})).toEqual({ error: "Unknown resource" });
    expect(resolveResource("person.games", { person_id: "1" })).toEqual({ error: "Unknown resource" });
    expect(resolveResource("__proto__", {})).toEqual({ error: "Unknown resource" });
  });

  it("maps games.list with person_id (including me) to person.games", () => {
    const resolved = resolveResource("games.list", { person_id: "me", page: 2, per_page: 50 });
    expect("error" in resolved).toBe(false);
    if ("error" in resolved) return;
    expect(resolved.resource).toBe("person.games");
    expect(resolved.userScoped).toBe(true);
    expect(resolved.path).toContain("/api/games?page=2&per_page=50");
    expect(resolved.path).toContain("person_id=me");
    expect(resolved.ttl).toEqual(TTL["person.games"]);
  });

  it("builds events.list lite queries and rejects unknown params", () => {
    const resolved = resolveResource("events.list", {
      start: "current",
      order_by: "start_date_asc",
      page: 1,
      per_page: 20,
      fields: "lite",
    });
    expect("error" in resolved).toBe(false);
    if ("error" in resolved) return;
    expect(resolved.resource).toBe("events.list");
    expect(resolved.path).toContain("start=current");
    expect(resolved.path).toContain("order_by=start_date_asc");
    expect(resolved.path).toContain("fields%5B%5D=Location");
    expect(resolved.path).not.toContain("Divisions");

    expect(resolveResource("events.list", { evil: "1" })).toEqual({ error: "Unknown param: evil" });
    expect(resolveResource("events.list", { start: "bogus" })).toEqual({ error: "Invalid param: start" });
  });

  it("requires person_id or event_id for teams.list", () => {
    expect(resolveResource("teams.list", {})).toEqual({ error: "Invalid params" });
    const resolved = resolveResource("teams.list", { person_id: "123", page: 1, per_page: 100 });
    expect("error" in resolved).toBe(false);
    if ("error" in resolved) return;
    expect(resolved.resource).toBe("teams.list");
    expect(resolved.userScoped).toBe(true);
    expect(resolved.path).toBe("/api/teams?page=1&per_page=100&person_id=123");
  });

  it("builds canonical cache keys deterministically", () => {
    const a = resolveResource("games.list", { team_id: "5", page: 1, per_page: 20 });
    const b = resolveResource("games.list", { per_page: 20, page: 1, team_id: "5" });
    expect("error" in a).toBe(false);
    expect("error" in b).toBe(false);
    if ("error" in a || "error" in b) return;
    expect(canonicalParamsHash(a.resource, a.params)).toBe(canonicalParamsHash(b.resource, b.params));
    expect(cacheKeyFor(a, ":u:abc")).toBe(cacheKeyFor(b, ":u:abc"));
    expect(cacheKeyFor(a)).not.toContain("abc");
  });

  it("uses the agreed Phase 1 TTLs", () => {
    expect(TTL["person.games"].staleMs).toBe(45 * 60_000);
    expect(TTL["games.list"].staleMs).toBe(2 * 60 * 60_000);
    expect(TTL["home.bootstrap"].freshMs).toBe(45_000);
  });
});

describe("resolveCaller upstream status mapping", () => {
  beforeEach(() => {
    setRuntimeForTests({ topscoreBaseUrl: "https://ts.test" });
  });

  it("maps only upstream auth failures to an invalid token and keeps outages retryable", async () => {
    const cases: Array<[number, number]> = [
      [401, 401],
      [403, 401],
      [419, 401],
      [429, 503],
      [500, 502],
      [503, 502],
    ];
    for (const [upstream, expected] of cases) {
      mockFetch(() => jsonBody({ error: "upstream" }, upstream));
      const result = await resolveCaller("tok");
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.status).toBe(expected);
      expect(result.message).not.toBe("");
    }

    mockFetch(() => {
      throw new Error("network down");
    });
    const network = await resolveCaller("tok");
    expect(network.ok).toBe(false);
    if (!network.ok) expect(network.status).toBe(504);

    mockFetch(() => jsonBody({ result: { first_name: "No Id" } }));
    const malformed = await resolveCaller("tok");
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.status).toBe(502);
  });
});

describe("live-window game detection", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");

  it("treats in-progress and nearby scheduled games as live", () => {
    expect(isLiveWindowGame({ status: "in_progress" }, now)).toBe(true);
    expect(
      isLiveWindowGame({ status: "scheduled", startDate: "2026-12-23T20:00:00Z" }, now),
    ).toBe(true);
    expect(
      isLiveWindowGame({ status: "scheduled", startDate: "2026-12-28T20:00:00Z" }, now),
    ).toBe(false);
    expect(isLiveWindowGame({ status: "completed", startDate: "2026-12-23T10:00:00Z" }, now)).toBe(false);
  });

  it("finds live games anywhere in envelopes", () => {
    const body = {
      result: [
        { id: 1, status: "completed", start_date: "2026-12-01 10:00:00" },
        { id: 2, status: "in_progress", start_date: "2026-12-23 10:00:00" },
      ],
    };
    expect(bodyContainsLiveWindowGame(body, now)).toBe(true);
    expect(bodyContainsLiveWindowGame({ result: [{ id: 1, status: "completed" }] }, now)).toBe(false);
  });

  it("parses timestamps without an explicit offset as UTC", () => {
    expect(startMsOfRow({ start_date: "2026-12-23 10:00:00" })).toBe(
      Date.parse("2026-12-23T10:00:00Z"),
    );
    expect(startMsOfRow({ start_date: "2026-12-23" })).toBe(Date.parse("2026-12-23T00:00:00Z"));
    expect(startMsOfRow({ start_date: "2026-12-23T10:00:00+02:00" })).toBe(
      Date.parse("2026-12-23T08:00:00Z"),
    );
    expect(startMsOfRow({ start_date: "not-a-date" })).toBeNull();
  });
});
