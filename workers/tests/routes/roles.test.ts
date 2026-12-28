import { beforeEach, describe, expect, it } from "vitest";
import {
  handleMeBootstrap,
  handleSyncMyRoles,
  handleSyncTeamMembers,
  handleUserCapabilities,
  resetRoleRouteStateForTests,
} from "../../src/routes/roles.ts";
import type { Env } from "../../src/types.ts";
import { createTestD1, jsonBody, jsonRequest, mockFetch, testContext } from "../helpers/d1.ts";

function envWith(db: ReturnType<typeof createTestD1>["db"], extra: Partial<Env> = {}): Env {
  return {
    DB: db,
    TOPSCORE_BASE_URL: "https://ts.test",
    TOPSCORE_CLIENT_ID: "cid",
    TOPSCORE_CLIENT_SECRET: "csecret",
    TOPSCORE_OAUTH_URL: "https://ts.test/oauth",
    SERVICE_SECRET: "svc-secret",
    ...extra,
  } as unknown as Env;
}

function req(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return jsonRequest(`https://api.test/v1/${path}`, body, headers);
}

function mockCaller(people: Record<string, Record<string, unknown>>): void {
  mockFetch(async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/persons/me") {
      const token = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const person = people[token];
      return person ? jsonBody({ result: person }) : jsonBody({ error: "bad" }, 401);
    }
    return jsonBody({ result: [] });
  });
}

describe("roles — me-bootstrap and capabilities", () => {
  beforeEach(() => {
    resetRoleRouteStateForTests();
  });

  it("user-capabilities reads app_roles and team_roles", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockCaller({ tok: { person_id: 42, is_mobile_edit_enabled: true } });
    await db
      .prepare(
        "INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator) VALUES ('42', 1, 0)",
      )
      .run();
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name) VALUES ('t1', '77', 'Fireflies')")
      .run();
    await db
      .prepare(
        "INSERT INTO team_members (id, team_id, topscore_person_id, role) VALUES ('m1', 't1', '42', 'captain')",
      )
      .run();

    const res = await handleUserCapabilities(
      req("user-capabilities", { topscoreToken: "tok", includeTeamRoles: true }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      is_org_admin: true,
      is_coordinator: false,
      can_edit_site: true,
      team_roles: { "77": "captain" },
    });

    const limited = await handleUserCapabilities(
      req("user-capabilities", { topscoreToken: "tok" }),
      env,
      testContext(),
    );
    expect((await limited.json()).team_roles).toBeUndefined();

    const invalid = await handleUserCapabilities(
      req("user-capabilities", { topscoreToken: "nope" }),
      env,
      testContext(),
    );
    expect(invalid.status).toBe(401);

    const missing = await handleUserCapabilities(req("user-capabilities", {}), env, testContext());
    expect(missing.status).toBe(400);
  });

  it("me-bootstrap returns capabilities and skips role sync while fresh", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockCaller({ tok: { person_id: 42 } });
    await db
      .prepare(
        "INSERT INTO role_sync_state (topscore_person_id, synced_at, last_error) VALUES ('42', ?, NULL)",
      )
      .bind(new Date().toISOString())
      .run();
    await db
      .prepare("INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator) VALUES ('42', 0, 1)")
      .run();
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name) VALUES ('t1', '77', 'Fireflies')")
      .run();
    await db
      .prepare(
        "INSERT INTO team_members (id, team_id, topscore_person_id, role) VALUES ('m1', 't1', '42', 'assistant_coach')",
      )
      .run();

    const res = await handleMeBootstrap(req("me-bootstrap", { topscoreToken: "tok" }), env, testContext());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.personId).toBe("42");
    expect(body.roleSyncFresh).toBe(true);
    expect(body.roleSyncError).toBeUndefined();
    expect(body.capabilities).toEqual({
      is_org_admin: false,
      is_coordinator: true,
      can_edit_site: false,
      team_roles: { "77": "assistant_coach" },
    });
  });

  it("sync-my-roles validates its token", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      if (url === "https://ts.test/api/persons/me") return jsonBody({ error: "bad" }, 401);
      return jsonBody({ result: [] });
    });

    const missing = await handleSyncMyRoles(req("sync-my-roles", {}), env, testContext());
    expect(missing.status).toBe(400);
    const invalid = await handleSyncMyRoles(req("sync-my-roles", { topscoreToken: "bad" }), env, testContext());
    expect(invalid.status).toBe(401);
  });

  it("fails closed when the base team list is incomplete", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/persons/me") return jsonBody({ result: { person_id: 42 } });
      if (parsed.pathname === "/api/teams" && !parsed.searchParams.get("registration_role")) {
        if (parsed.searchParams.get("page") === "1") {
          return jsonBody({ result: [{ id: 77, name: "Fireflies" }], count: 200 });
        }
        return jsonBody({ result: [], count: 200 });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleSyncMyRoles(
      req("sync-my-roles", { topscoreToken: "tok" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "TopScore teams lookup failed; nothing was changed",
    });
  });

  it("returns persisted roles and leaves managed memberships intact when a probe fails", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await db
      .prepare(
        "INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator, source) VALUES ('42', 1, 1, 'api-seed')",
      )
      .run();
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name) VALUES ('t1', '77', 'Fireflies')")
      .run();
    await db
      .prepare(
        "INSERT INTO team_members (id, team_id, topscore_person_id, role) VALUES ('m1', 't1', '42', 'captain')",
      )
      .run();

    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/persons/me") return jsonBody({ result: { person_id: 42 } });
      if (parsed.pathname === "/api/teams") {
        if (parsed.searchParams.get("registration_role") === "admin") {
          return jsonBody({ error: "down" }, 503);
        }
        if (!parsed.searchParams.get("registration_role")) {
          return jsonBody({ result: [{ id: 77, name: "Fireflies" }] });
        }
        return jsonBody({ result: [] });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleSyncMyRoles(
      req("sync-my-roles", { topscoreToken: "tok" }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      probesOk: false,
      is_coordinator: true,
      is_org_admin: true,
      appRolesAction: "skipped-probe-failure",
      teamMembersRemoved: 0,
    });
    const members = await db
      .prepare("SELECT id, role FROM team_members WHERE topscore_person_id = '42'")
      .all<{ id: string; role: string }>();
    expect(members.results).toEqual([{ id: "m1", role: "captain" }]);
  });

  it("sync-my-roles records failures in role_sync_state and clears them on success", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    const mockTeamsDown = () =>
      mockFetch(async (url) => {
        const parsed = new URL(url);
        if (parsed.pathname === "/api/persons/me") return jsonBody({ result: { person_id: 42 } });
        if (parsed.pathname === "/api/teams") return jsonBody({ error: "down" }, 503);
        return jsonBody({ result: [] });
      });
    mockTeamsDown();

    const failed = await handleSyncMyRoles(
      req("sync-my-roles", { topscoreToken: "tok" }),
      env,
      testContext(),
    );
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({
      error: "TopScore teams lookup failed; nothing was changed",
    });
    const failureRow = await db
      .prepare("SELECT synced_at, last_error FROM role_sync_state WHERE topscore_person_id = '42'")
      .first<{ synced_at: string | null; last_error: string | null }>();
    expect(failureRow?.synced_at).toBeNull();
    expect(failureRow?.last_error).toContain("TopScore teams lookup failed");

    // me-bootstrap surfaces the sync error and retries because no fresh sync exists.
    mockTeamsDown();
    const bootstrap = await handleMeBootstrap(
      req("me-bootstrap", { topscoreToken: "tok" }),
      env,
      testContext(),
    );
    const bootstrapBody = await bootstrap.json();
    expect(bootstrapBody.roleSyncFresh).toBe(false);
    expect(bootstrapBody.roleSyncError).toBe("Role sync failed");

    mockCaller({ tok: { person_id: 42 } });
    const ok = await handleSyncMyRoles(req("sync-my-roles", { topscoreToken: "tok" }), env, testContext());
    expect(ok.status).toBe(200);
    const successRow = await db
      .prepare("SELECT synced_at, last_error FROM role_sync_state WHERE topscore_person_id = '42'")
      .first<{ synced_at: string | null; last_error: string | null }>();
    expect(successRow?.synced_at).toBeTruthy();
    expect(successRow?.last_error).toBeNull();
  });
});

describe("sync-team-members", () => {
  it("syncs teams and memberships from registrations for a service caller", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/events") {
        return jsonBody({ result: [{ id: 10, name: "Spring League" }] });
      }
      if (parsed.pathname === "/api/registrations") {
        if (parsed.searchParams.get("page") === "1") {
          return jsonBody({
            result: [
              {
                person_id: 42,
                team_id: 77,
                role: "captain",
                Team: { id: 77, name: "Fireflies", division_name: "Open" },
              },
            ],
          });
        }
        return jsonBody({ result: [] });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleSyncTeamMembers(
      req("sync-team-members", { serviceToken: "svc-secret", maxEvents: 1 }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      eventsScanned: 1,
      registrations: 1,
      teams: 1,
      members: 1,
      service: true,
      callerPersonId: null,
    });

    const teams = await db
      .prepare("SELECT topscore_id, name, division FROM teams")
      .all<{ topscore_id: string; name: string; division: string }>();
    expect(teams.results).toEqual([{ topscore_id: "77", name: "Fireflies", division: "Open" }]);
    const members = await db
      .prepare("SELECT topscore_person_id, role FROM team_members")
      .all<{ topscore_person_id: string; role: string }>();
    expect(members.results).toEqual([{ topscore_person_id: "42", role: "captain" }]);
  });

  it("rejects non-admin callers and missing tokens", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    mockCaller({ tok: { person_id: 42 } });

    const missing = await handleSyncTeamMembers(req("sync-team-members", {}), env, testContext());
    expect(missing.status).toBe(400);

    const forbidden = await handleSyncTeamMembers(
      req("sync-team-members", { topscoreToken: "tok" }),
      env,
      testContext(),
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "Coordinator or admin role required" });

    const invalid = await handleSyncTeamMembers(
      req("sync-team-members", { topscoreToken: "bad" }),
      env,
      testContext(),
    );
    expect(invalid.status).toBe(401);
  });

  it("prunes stale members of synced teams and counts distinct teams/members", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name, division) VALUES ('t1', '77', 'Fireflies', 'Open'), ('t2', '88', 'Other', 'Womens')")
      .run();
    await db
      .prepare(
        `INSERT INTO team_members (id, team_id, topscore_person_id, role)
         VALUES ('m-keep', 't1', '42', 'player'), ('m-stale', 't1', '99', 'player'), ('m-other', 't2', '55', 'player')`,
      )
      .run();
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/events") {
        return jsonBody({ result: [{ id: 10 }, { id: 11 }] });
      }
      if (parsed.pathname === "/api/registrations") {
        if (parsed.searchParams.get("page") === "1") {
          // Same team/person appears in both events: one distinct team, one member.
          return jsonBody({
            result: [
              {
                person_id: 42,
                team_id: 77,
                role: "captain",
                Team: { id: 77, name: "Fireflies", division_name: "Open" },
              },
            ],
          });
        }
        return jsonBody({ result: [] });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleSyncTeamMembers(
      req("sync-team-members", { serviceToken: "svc-secret", maxEvents: 2 }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      eventsScanned: 2,
      registrations: 2,
      teams: 1,
      members: 1,
      membersRemoved: 1,
    });

    const members = await db
      .prepare("SELECT id, team_id, topscore_person_id, role FROM team_members ORDER BY id")
      .all<{ id: string; team_id: string; topscore_person_id: string; role: string }>();
    expect(members.results).toEqual([
      { id: "m-keep", team_id: "t1", topscore_person_id: "42", role: "captain" },
      { id: "m-other", team_id: "t2", topscore_person_id: "55", role: "player" },
    ]);
  });

  it("does not prune and reports partial when event pagination is incomplete", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name) VALUES ('t1', '77', 'Fireflies')")
      .run();
    await db
      .prepare(
        "INSERT INTO team_members (id, team_id, topscore_person_id, role) VALUES ('m-stale', 't1', '99', 'player')",
      )
      .run();
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/events") {
        if (parsed.searchParams.get("page") === "1") {
          return jsonBody({ result: [{ id: 10 }], count: 200 });
        }
        return jsonBody({ result: [], count: 200 });
      }
      if (parsed.pathname === "/api/registrations") {
        return jsonBody({
          result: [
            {
              person_id: 42,
              team_id: 77,
              role: "player",
              Team: { id: 77, name: "Fireflies", division_name: "Open" },
            },
          ],
          count: 1,
        });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleSyncTeamMembers(
      req("sync-team-members", { serviceToken: "svc-secret", maxEvents: 1 }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      eventsScanned: 1,
      membersRemoved: 0,
      partial: true,
    });
    const members = await db
      .prepare("SELECT id FROM team_members ORDER BY id")
      .all<{ id: string }>();
    expect(members.results.map((m) => m.id)).toContain("m-stale");
  });

  it("preserves managed roles during a complete scan and prunes only unmanaged stale rows", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name) VALUES ('t1', '77', 'Fireflies')")
      .run();
    await db
      .prepare(
        `INSERT INTO team_members (id, team_id, topscore_person_id, role)
         VALUES ('m-keep-role', 't1', '42', 'captain'), ('m-stale-role', 't1', '99', 'coach'), ('m-stale-player', 't1', '88', 'player')`,
      )
      .run();
    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/events") return jsonBody({ result: [{ id: 10 }], count: 1 });
      if (parsed.pathname === "/api/registrations") {
        return jsonBody({
          result: [
            {
              person_id: 42,
              team_id: 77,
              role: "player",
              Team: { id: 77, name: "Fireflies", division_name: "Open" },
            },
          ],
          count: 1,
        });
      }
      return jsonBody({ result: [] });
    });

    const res = await handleSyncTeamMembers(
      req("sync-team-members", { serviceToken: "svc-secret", maxEvents: 1 }),
      env,
      testContext(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      membersRemoved: 1,
      partial: false,
    });
    const members = await db
      .prepare("SELECT id, role FROM team_members ORDER BY id")
      .all<{ id: string; role: string }>();
    expect(members.results).toEqual([
      { id: "m-keep-role", role: "captain" },
      { id: "m-stale-role", role: "coach" },
    ]);
  });

  it("returns 502 on TopScore failures without pruning or changing members", async () => {
    const { db } = createTestD1();
    const env = envWith(db);
    await db
      .prepare("INSERT INTO teams (id, topscore_id, name) VALUES ('t1', '77', 'Fireflies')")
      .run();
    await db
      .prepare("INSERT INTO team_members (id, team_id, topscore_person_id, role) VALUES ('m1', 't1', '42', 'captain')")
      .run();

    mockFetch(async (url) => {
      const parsed = new URL(url);
      if (url === "https://ts.test/oauth") return jsonBody({ access_token: "x.e30.y" });
      if (parsed.pathname === "/api/events") return jsonBody({ result: [{ id: 10 }] });
      if (parsed.pathname === "/api/registrations") return jsonBody({ error: "down" }, 503);
      return jsonBody({ result: [] });
    });

    const res = await handleSyncTeamMembers(
      req("sync-team-members", { serviceToken: "svc-secret", maxEvents: 1 }),
      env,
      testContext(),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "TopScore registrations lookup failed; nothing was changed",
    });
    const members = await db
      .prepare("SELECT id, topscore_person_id, role FROM team_members")
      .all<{ id: string; topscore_person_id: string; role: string }>();
    expect(members.results).toEqual([{ id: "m1", topscore_person_id: "42", role: "captain" }]);
  });
});
