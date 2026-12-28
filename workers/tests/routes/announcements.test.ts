import { afterEach, describe, expect, it } from "vitest";
import {
  handleAnnouncementReads,
  handleAnnouncementSignals,
  handleCreateAnnouncement,
  handleFeedback,
  handleListAnnouncements,
  handleManageAnnouncement,
  isSafeTargetId,
  sanitizeAnnouncementContent,
} from "../../src/routes/announcements.ts";
import type { Env } from "../../src/types.ts";
import {
  createTestD1,
  jsonBody,
  jsonRequest,
  mockFetch,
  testContext,
} from "../helpers/d1.ts";

const base = "https://api.test/v1";

function setupPeople(
  people: Record<string, { id: number; first_name?: string; last_name?: string }>,
  teamsByPerson: Record<string, unknown[]> = {},
  eventsByPerson: Record<string, unknown[]> = {},
): void {
  mockFetch((url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/persons/me") {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      const token = auth.replace(/^Bearer\s+/i, "");
      const person = people[token];
      if (!person) return jsonBody({ error: "unauthorized" }, 401);
      return jsonBody({ result: person });
    }
    if (parsed.pathname === "/api/teams") {
      const pid = parsed.searchParams.get("person_id") ?? "";
      return jsonBody({ result: teamsByPerson[pid] ?? [] });
    }
    if (parsed.pathname === "/api/events") {
      const pid = parsed.searchParams.get("person_id") ?? "";
      return jsonBody({ result: eventsByPerson[pid] ?? [] });
    }
    return jsonBody({ result: [] });
  });
}

afterEach(() => {
  // Each test sets its own fetch mock.
});

describe("announcements helpers", () => {
  it("sanitizes content to a strict tag allowlist", () => {
    const out = sanitizeAnnouncementContent(
      '<p onclick="x()">Hi<script>alert(1)</script><strong>there</strong><img src=x><a href="javascript:evil">link</a></p>',
    );
    expect(out).toBe("<p>Hi<strong>there</strong>link</p>");
    expect(out).not.toContain("script");
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("javascript:");
  });

  it("rejects target ids containing filter-breaking characters", () => {
    expect(isSafeTargetId("Women's 4v4")).toBe(true);
    expect(isSafeTargetId('team"or(1=1)')).toBe(false);
    expect(isSafeTargetId("a,b")).toBe(false);
    expect(isSafeTargetId("line\nbreak")).toBe(false);
    expect(isSafeTargetId("")).toBe(false);
    expect(isSafeTargetId("x".repeat(201))).toBe(false);
  });
});

describe("create-announcement + list-announcements", () => {
  it("creates audience-scoped announcements and lists only for the audience", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();
    await db
      .prepare(
        "INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator, source) VALUES ('1', 1, 0, 'manual')",
      )
      .run();

    setupPeople(
      {
        "admin-token": { id: 1, first_name: "Ada", last_name: "Admin" },
        "member-token": { id: 2, first_name: "Mel", last_name: "Member" },
        "outsider-token": { id: 3, first_name: "Oli", last_name: "Outsider" },
      },
      { "2": [{ id: 777, name: "Team A", division_name: "Open" }] },
      {},
    );

    const createRes = await handleCreateAnnouncement(
      jsonRequest(`${base}/create-announcement`, {
        topscoreToken: "admin-token",
        targetType: "league",
        targetId: "777",
        title: "  Game moved  ",
        content: "<p>Now at <strong>Field 2</strong></p><script>x</script>",
        isUrgent: false,
        announcementType: "game",
      }),
      env,
      ctx,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.title).toBe("Game moved");
    expect(created.content).toBe("<p>Now at <strong>Field 2</strong></p>");
    expect(created.is_urgent).toBe(false);
    expect(created.author_role).toBe("league_admin");
    expect(created.author_name).toBe("Ada Admin");

    const sigRow = await db
      .prepare("SELECT announcement_id, kind FROM announcement_signals")
      .first<{ announcement_id: string; kind: string }>();
    expect(sigRow).toEqual({ announcement_id: created.id, kind: "created" });
    const audRow = await db
      .prepare("SELECT announcement_id, audience_key FROM announcement_audiences")
      .first<{ announcement_id: string; audience_key: string }>();
    expect(audRow).toEqual({ announcement_id: created.id, audience_key: "777" });

    const listFor = async (token: string) => {
      const res = await handleListAnnouncements(
        jsonRequest(`${base}/list-announcements`, {
          topscoreToken: token,
          action: "list",
          limit: 50,
          offset: 0,
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { data: Array<Record<string, unknown>>; pagination: Record<string, unknown> };
    };

    const memberList = await listFor("member-token");
    expect(memberList.data).toHaveLength(1);
    expect(memberList.data[0].id).toBe(created.id);
    expect(memberList.data[0].is_urgent).toBe(false);
    expect(memberList.pagination).toMatchObject({ total: 1, limit: 50, offset: 0, hasMore: false, nextOffset: 1 });

    const outsiderList = await listFor("outsider-token");
    expect(outsiderList.data).toHaveLength(0);
    expect(outsiderList.pagination).toMatchObject({ total: 0, hasMore: false });

    const adminList = await listFor("admin-token");
    expect(adminList.data).toHaveLength(1);

    const getForOutsider = await handleListAnnouncements(
      jsonRequest(`${base}/list-announcements`, {
        topscoreToken: "outsider-token",
        action: "get",
        id: created.id,
      }),
      env,
      ctx,
    );
    expect(getForOutsider.status).toBe(200);
    expect(await getForOutsider.json()).toEqual({ data: null });

    const getForMember = await handleListAnnouncements(
      jsonRequest(`${base}/list-announcements`, {
        topscoreToken: "member-token",
        action: "get",
        id: created.id,
      }),
      env,
      ctx,
    );
    const memberGet = (await getForMember.json()) as { data: Record<string, unknown> };
    expect(memberGet.data.id).toBe(created.id);

    const badGet = await handleListAnnouncements(
      jsonRequest(`${base}/list-announcements`, {
        topscoreToken: "member-token",
        action: "get",
        id: "not-a-uuid",
      }),
      env,
      ctx,
    );
    expect(badGet.status).toBe(400);
    expect(await badGet.json()).toEqual({ error: "Invalid announcement id" });
  });

  it("maps upstream verification outages instead of treating them as invalid tokens", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    mockFetch(async () => jsonBody({ error: "down" }, 503));
    const res = await handleListAnnouncements(
      jsonRequest(`${base}/list-announcements`, {
        topscoreToken: "member-token",
        action: "list",
        limit: 50,
        offset: 0,
      }),
      env,
      testContext(),
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).not.toBe("Invalid TopScore token");
  });

  it("validates payloads, roles, and authorization", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();
    setupPeople({ "member-token": { id: 2 }, "admin-token": { id: 1 } });
    await db
      .prepare("INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator) VALUES ('1', 1, 0)")
      .run();

    const call = (body: Record<string, unknown>) =>
      handleCreateAnnouncement(jsonRequest(`${base}/create-announcement`, body), env, ctx);

    expect(
      (
        await call({
          topscoreToken: "member-token",
          targetType: "league",
          targetId: "pada-global",
          title: "Hi",
          content: "Body",
          announcementType: "pada_org",
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await call({
          topscoreToken: "admin-token",
          targetType: "league",
          targetId: "1",
          title: "x".repeat(101),
          content: "Body",
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await call({
          topscoreToken: "admin-token",
          targetType: "league",
          targetId: 'bad"(id)',
          title: "Hi",
          content: "Body",
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await call({
          topscoreToken: "member-token",
          targetType: "team",
          targetId: "999",
          title: "Hi",
          content: "Body",
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await call({
          topscoreToken: "member-token",
          targetType: "invalid",
          targetId: "1",
          title: "Hi",
          content: "Body",
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await call({
          topscoreToken: "admin-token",
          targetType: "league",
          targetId: "1",
          title: "Hi",
          content: "Body",
          expiresAt: "not-a-date",
        })
      ).status,
    ).toBe(400);

    const ok = await call({
      topscoreToken: "admin-token",
      targetType: "league",
      targetId: "pada-global",
      title: "Org post",
      content: "<b>Hello</b>",
      announcementType: "pada_org",
    });
    expect(ok.status).toBe(201);
    const created = (await ok.json()) as Record<string, unknown>;
    expect(created.target_type).toBe("league");
    expect(created.target_id).toBe("pada-global");
  });
});

describe("manage-announcement", () => {
  it("emits signals for toggle/expire/delete and enforces authority", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();
    await db
      .prepare("INSERT INTO app_roles (topscore_person_id, is_org_admin, is_coordinator) VALUES ('1', 1, 0)")
      .run();
    setupPeople({ "admin-token": { id: 1 }, "other-token": { id: 9 } });

    const createdRes = await handleCreateAnnouncement(
      jsonRequest(`${base}/create-announcement`, {
        topscoreToken: "admin-token",
        targetType: "league",
        targetId: "pada-global",
        title: "Notice",
        content: "Body",
        isUrgent: false,
      }),
      env,
      ctx,
    );
    const created = (await createdRes.json()) as { id: string };

    const manage = (body: Record<string, unknown>, token = "admin-token") =>
      handleManageAnnouncement(
        jsonRequest(`${base}/manage-announcement`, {
          topscoreToken: token,
          announcementId: created.id,
          ...body,
        }),
        env,
        ctx,
      );

    expect((await manage({ action: "delete" }, "other-token")).status).toBe(403);
    expect((await manage({ action: "bogus" })).status).toBe(400);
    const badToggle = await manage({ action: "toggle_urgent", isUrgent: "true" });
    expect(badToggle.status).toBe(400);
    expect((await badToggle.json()) as { error: string }).toEqual({
      error: "isUrgent must be a boolean",
    });

    const toggleOn = await manage({ action: "toggle_urgent", isUrgent: true });
    expect(toggleOn.status).toBe(200);
    const rowAfterToggle = await db
      .prepare("SELECT is_urgent FROM announcements WHERE id = ?")
      .bind(created.id)
      .first<{ is_urgent: number }>();
    expect(rowAfterToggle?.is_urgent).toBe(1);
    await ctx.settle();

    const toggleOff = await manage({ action: "toggle_urgent", isUrgent: false });
    expect(toggleOff.status).toBe(200);
    const rowOff = await db
      .prepare("SELECT is_urgent FROM announcements WHERE id = ?")
      .bind(created.id)
      .first<{ is_urgent: number }>();
    expect(rowOff?.is_urgent).toBe(0);

    const expire = await manage({ action: "expire" });
    expect(expire.status).toBe(200);
    const rowExpired = await db
      .prepare("SELECT expires_at FROM announcements WHERE id = ?")
      .bind(created.id)
      .first<{ expires_at: string | null }>();
    expect(rowExpired?.expires_at).toBeTruthy();
    expect(Date.parse(rowExpired!.expires_at!)).toBeLessThanOrEqual(Date.now());

    const { results: signalsBeforeDelete } = await db
      .prepare("SELECT kind FROM announcement_signals ORDER BY id ASC")
      .all<{ kind: string }>();
    expect(signalsBeforeDelete.map((s) => s.kind)).toEqual(["created", "updated", "updated", "updated"]);

    const del = await manage({ action: "delete" });
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ success: true });

    const gone = await db
      .prepare("SELECT id FROM announcements WHERE id = ?")
      .bind(created.id)
      .first<{ id: string }>();
    expect(gone).toBeNull();

    const { results: signalsAfterDelete } = await db
      .prepare("SELECT announcement_id, kind FROM announcement_signals ORDER BY id ASC")
      .all<{ announcement_id: string | null; kind: string }>();
    const last = signalsAfterDelete[signalsAfterDelete.length - 1];
    // Signals carry their own snapshot and no longer depend on an FK to
    // `announcements`, so the delete signal keeps the announcement id.
    expect(last).toEqual({ announcement_id: created.id, kind: "deleted" });
  });
});

describe("announcement-signals + announcement-reads + feedback", () => {
  it("supports initialized cursor polling", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();
    setupPeople({ "member-token": { id: 2 } });
    await db.prepare("INSERT INTO announcements (id, author_id, author_name, author_role, target_type, target_id, title, content) VALUES (?, '1', 'A', 'league_admin', 'league', 'k', 'T', 'C')").bind("a1").run();
    await db.prepare("INSERT INTO announcement_signals (announcement_id, kind) VALUES ('a1', 'created')").run();

    const poll = (body: Record<string, unknown>) =>
      handleAnnouncementSignals(
        jsonRequest(`${base}/announcement-signals`, { topscoreToken: "member-token", ...body }),
        env,
        ctx,
      );

    const init = await poll({});
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as { data: unknown[]; latestId: number };
    expect(initBody.data).toEqual([]);
    expect(initBody.latestId).toBe(1);

    // Signals are filtered to the snapshotted audience/author. Unfiltered
    // historic rows without a snapshot stay hidden but still advance the cursor.
    await db
      .prepare("INSERT INTO announcement_signals (announcement_id, kind, audience_json) VALUES ('a1', 'updated', '[\"pada-global\"]')")
      .run();
    await db
      .prepare("INSERT INTO announcement_signals (announcement_id, kind) VALUES ('a1', 'deleted')")
      .run();
    const next = await poll({ afterId: initBody.latestId });
    const nextBody = (await next.json()) as { data: Array<{ id: number; kind: string }>; latestId: number };
    expect(nextBody.data.map((r) => r.kind)).toEqual(["updated"]);
    expect(nextBody.latestId).toBe(3);

    const empty = await poll({ afterId: 3 });
    expect(await empty.json()).toEqual({ data: [], latestId: 3 });

    expect((await poll({ afterId: -1 })).status).toBe(400);
    expect((await handleAnnouncementSignals(jsonRequest(`${base}/announcement-signals`, {}), env, ctx)).status).toBe(400);
  });

  it("inserts token-verified read receipts idempotently", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();
    setupPeople({ "member-token": { id: 2 } });
    const annId = "11111111-1111-4111-8111-111111111111";
    await db.prepare("INSERT INTO announcements (id, author_id, author_name, author_role, target_type, target_id, title, content) VALUES (?, '1', 'A', 'league_admin', 'league', 'k', 'T', 'C')").bind(annId).run();
    await db
      .prepare("INSERT INTO announcement_audiences (announcement_id, audience_key) VALUES (?, 'pada-global')")
      .bind(annId)
      .run();

    const read = () =>
      handleAnnouncementReads(
        jsonRequest(`${base}/announcement-reads`, { topscoreToken: "member-token", announcementId: annId }),
        env,
        ctx,
      );
    expect((await read()).status).toBe(200);
    expect((await read()).status).toBe(200);
    const { results } = await db
      .prepare("SELECT user_id FROM announcement_reads WHERE announcement_id = ?")
      .bind(annId)
      .all<{ user_id: string }>();
    expect(results).toEqual([{ user_id: "2" }]);

    const invalid = await handleAnnouncementReads(
      jsonRequest(`${base}/announcement-reads`, { topscoreToken: "member-token", announcementId: "nope" }),
      env,
      ctx,
    );
    expect(invalid.status).toBe(400);
    const noToken = await handleAnnouncementReads(
      jsonRequest(`${base}/announcement-reads`, { announcementId: annId }),
      env,
      ctx,
    );
    expect(noToken.status).toBe(400);
  });

  it("stores validated feedback", async () => {
    const { db } = createTestD1();
    const env = { DB: db } as unknown as Env;
    const ctx = testContext();
    setupPeople({ "fb-token": { id: 42 } });

    // A client-supplied userId is not trusted for attribution.
    const ok = await handleFeedback(
      jsonRequest(`${base}/feedback`, {
        category: "bug",
        subject: "Crash on open",
        description: "Steps to reproduce...",
        appVersion: "1.2.3",
        platform: "ios",
        osVersion: "18.1",
        userId: "42",
      }),
      env,
      ctx,
    );
    expect(ok.status).toBe(201);
    const row = await db
      .prepare("SELECT * FROM feedback WHERE subject = ?")
      .bind("Crash on open")
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      category: "bug",
      subject: "Crash on open",
      description: "Steps to reproduce...",
      app_version: "1.2.3",
      platform: "ios",
      os_version: "18.1",
      topscore_person_id: null,
    });

    // Attribution comes from a verified TopScore token.
    const verified = await handleFeedback(
      jsonRequest(`${base}/feedback`, {
        category: "feature",
        subject: "Verified sender",
        description: "Hello",
        topscoreToken: "fb-token",
        userId: "999",
      }),
      env,
      ctx,
    );
    expect(verified.status).toBe(201);
    const verifiedRow = await db
      .prepare("SELECT * FROM feedback WHERE subject = ?")
      .bind("Verified sender")
      .first<Record<string, unknown>>();
    expect(verifiedRow).toMatchObject({ topscore_person_id: "42" });

    for (const bad of [
      { category: "other", subject: "s", description: "d" },
      { category: "feature", subject: "", description: "d" },
      { category: "feature", subject: "s", description: "" },
      { category: "feature", subject: "x".repeat(201), description: "d" },
      { category: "feature", subject: "s", description: "x".repeat(5001) },
    ]) {
      const res = await handleFeedback(jsonRequest(`${base}/feedback`, bad), env, ctx);
      expect(res.status).toBe(400);
    }
  });
});
