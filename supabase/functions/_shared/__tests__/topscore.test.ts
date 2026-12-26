import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  bodyContainsLiveWindowGame,
  cacheKeyFor,
  canonicalParamsHash,
  isLiveWindowGame,
  resolveResource,
  TTL,
} from "../topscore.ts";

function ok(resource: string, params: Record<string, unknown>) {
  const resolved = resolveResource(resource, params);
  assert(!("error" in resolved), `expected ${resource} to resolve, got ${JSON.stringify(resolved)}`);
  return resolved as Exclude<typeof resolved, { error: string }>;
}

function err(resource: unknown, params: unknown): string {
  const resolved = resolveResource(resource, params);
  assert("error" in resolved, `expected ${resource} to be rejected`);
  return (resolved as { error: string }).error;
}

Deno.test("allowlist rejects unknown resources and internal-only resources", () => {
  err("foo.bar", {});
  err("person.games", { person_id: "1" });
  err("home.bootstrap", {});
  err(null, {});
  err(42, {});
});

Deno.test("allowlist rejects unknown params and malformed values", () => {
  err("events.list", { not_a_param: 1 });
  err("events.list", { url: "https://evil.example" });
  err("event.show", {});
  err("event.show", { id: "abc" });
  err("event.show", { id: "1; DROP TABLE" });
  err("events.list", { page: "x" });
  err("events.list", { page: { nested: true } });
  err("events.list", { start: "yesterday" });
  err("teams.list", {});
  err("teams.list", { person_id: "abc" });
  err("teams.list", { person_id: "me", registration_role: "superuser" });
  err("team.roster", { team_id: "1" }); // event_id required
  err("team.roster", { team_id: "1", event_id: "2", role: "superuser" });
  err("games.list", {}); // needs event_id / person_id / team_id
  err("games.list", { person_id: "1", min_date: "not-a-date" });
  err("games.list", { person_id: "1", order_by: "random" });
});

Deno.test("events.list builds the canonical TopScore path and clamps bounds", () => {
  const resolved = ok("events.list", { start: "current", order_by: "start_date_asc", page: 99, per_page: 999 });
  assertEquals(resolved.path.startsWith("/api/events?"), true);
  assert(resolved.path.includes("page=20"));
  assert(resolved.path.includes("per_page=100"));
  assert(resolved.path.includes("start=current"));
  assert(resolved.path.includes("order_by=start_date_asc"));
  assert(resolved.path.includes("fields%5B%5D=Location"));
  assert(resolved.path.includes("fields%5B%5D=Divisions"));
  assertEquals(resolved.userScoped, false);
  assertEquals(resolved.ttl, TTL["events.list"]);

  const lite = ok("events.list", { start: "current", fields: "lite" });
  assertEquals(lite.path.includes("Divisions"), false);
  assertEquals(lite.path.includes("Tags"), false);
  assertEquals(lite.params.fields, "lite");
});

Deno.test("person-scoped resources are flagged userScoped", () => {
  const events = ok("events.list", { person_id: "12345", start: "all" });
  assertEquals(events.userScoped, true);
  assert(events.path.includes("person_id=12345"));

  const teams = ok("teams.list", { person_id: "12345", registration_role: "captain" });
  assertEquals(teams.userScoped, true);
  assert(teams.path.includes("registration_role=captain"));

  const roster = ok("team.roster", { team_id: "10", event_id: "20", role: "captain" });
  assertEquals(roster.userScoped, true);
  assert(roster.path.includes("role=captain"));
  assertEquals(roster.path.startsWith("/api/persons?"), true);
});

Deno.test("games.list supports person windows and switches to the person.games TTL", () => {
  const shared = ok("games.list", { event_id: "77", page: 2, per_page: 100 });
  assertEquals(shared.resource, "games.list");
  assertEquals(shared.userScoped, false);
  assert(shared.path.includes("event_id=77"));
  assert(shared.path.includes("page=2"));

  const person = ok("games.list", {
    person_id: "12345",
    min_date: "2026-06-20",
    max_date: "2027-06-20",
    order_by: "start_date_asc",
    page: 1,
    per_page: 100,
  });
  assertEquals(person.resource, "person.games");
  assertEquals(person.userScoped, true);
  assertEquals(person.ttl, TTL["person.games"]);
  assert(person.ttl.freshMs <= 120_000);
  assert(person.path.includes("person_id=12345"));
  assert(person.path.includes("min_date=2026-06-20"));
  assert(person.path.includes("max_date=2027-06-20"));
  assert(person.path.includes("order_by=start_date%20asc"));
  assert(person.path.includes("fields%5B%5D=Location"));
});

Deno.test("event.show / fields / standings / bracket / team.show paths", () => {
  assertEquals(ok("event.show", { id: "5" }).path.startsWith("/api/events?id=5&"), true);
  assertEquals(ok("event.fields", { event_id: "5" }).path.startsWith("/api/fields?event_id=5&"), true);
  assertEquals(ok("event.standings", { event_id: "5" }).path, "/api/events/5/standings");
  assertEquals(ok("event.bracket", { event_id: "5" }).path, "/api/events/5/bracket");
  const team = ok("team.show", { id: "9", fields: "StandingRoster" });
  assertEquals(team.path, "/api/teams/show?id=9&fields%5B%5D=StandingRoster");
  err("team.show", { id: "9", fields: "Roster" });
});

Deno.test("live-window detection flags in-progress and ±24h scheduled games only", () => {
  const now = Date.parse("2026-12-20T12:00:00.000Z");
  assertEquals(isLiveWindowGame({ status: "in_progress", start_date: "2026-01-01 00:00:00" }, now), true);
  assertEquals(isLiveWindowGame({ status: "scheduled", start_date: "2026-12-20 18:00:00" }, now), true);
  assertEquals(isLiveWindowGame({ status: "scheduled", start_date: "2026-12-19 12:00:00" }, now), true);
  assertEquals(isLiveWindowGame({ status: "scheduled", start_date: "2026-12-25 12:00:00" }, now), false);
  assertEquals(isLiveWindowGame({ status: "completed", start_date: "2026-12-20 12:00:00" }, now), false);
  assertEquals(isLiveWindowGame(null, now), false);

  assertEquals(bodyContainsLiveWindowGame({ result: [{ id: 1, status: "scheduled", start_date: "2026-12-20 18:00:00" }] }, now), true);
  assertEquals(bodyContainsLiveWindowGame({ result: [{ id: 1, status: "scheduled", start_date: "2026-12-25 18:00:00" }] }, now), false);
  assertEquals(bodyContainsLiveWindowGame({ status: "in_progress", startDate: "2026-12-20T12:00:00.000Z" }, now), true);
  assertEquals(bodyContainsLiveWindowGame({ result: { id: 9 } }, now), false);
});

Deno.test("cache keys are stable regardless of param insertion order", () => {
  const a = ok("games.list", { person_id: "1", page: 1, per_page: 100 });
  const b = ok("games.list", { per_page: 100, page: 1, person_id: "1" });
  assertEquals(cacheKeyFor(a), cacheKeyFor(b));
  assertEquals(
    canonicalParamsHash("events.list", { page: 1, start: "current" }),
    "events.list?page=1&start=current",
  );
  assert(cacheKeyFor(a, ":u:abc").endsWith(":u:abc"));
});
