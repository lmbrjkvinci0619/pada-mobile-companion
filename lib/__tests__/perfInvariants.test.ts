import fs from "fs";
import path from "path";
import type { QueryClient } from "@tanstack/react-query";

jest.mock("@/lib/perf", () => ({ trackPerf: jest.fn() }));
import { CACHE_CONFIG, STALE_TIME } from "@/constants/cache";
import {
  PERSISTED_CACHE_MAX_AGE_MS,
  isPersistableQueryKey,
  shouldDehydrateQueryForCache,
} from "@/lib/queryPersister";
import { queryClient } from "@/lib/queryClient";
import {
  LIVE_POLL_INTERVAL_MS,
  hasLiveGames,
  isLiveGame,
  isPastGame,
  isSameLocalDay,
  livePollInterval,
  liveStaleTime,
} from "@/lib/live";
import { refreshStale } from "@/lib/refresh";
import { trackPerf } from "@/lib/perf";

const trackPerfMock = trackPerf as unknown as jest.Mock;
import { queryKeys } from "@/lib/queryKeys";
import type { Event } from "@/types";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type PrefetchOptions = Parameters<QueryClient["prefetchQuery"]>[0];

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

function game(overrides: Partial<Event>): Event {
  return {
    id: "g1",
    type: "game",
    title: "Game",
    status: "scheduled",
    startDate: new Date().toISOString(),
    ...overrides,
  } as Event;
}

describe("persistence invariants (plan §6.1)", () => {
  it("gcTime is at least the persisted cache maxAge", () => {
    const gcTime = queryClient.getDefaultOptions().queries?.gcTime;
    expect(typeof gcTime).toBe("number");
    expect(gcTime as number).toBeGreaterThanOrEqual(PERSISTED_CACHE_MAX_AGE_MS);
  });

  it("shared cache constants stay in sync", () => {
    expect(PERSISTED_CACHE_MAX_AGE_MS).toBe(CACHE_CONFIG.persistedMaxAge);
    expect(CACHE_CONFIG.defaultGcTime).toBeGreaterThanOrEqual(CACHE_CONFIG.persistedMaxAge);
    expect(CACHE_CONFIG.persistedMaxAge).toBe(7 * DAY);
  });

  it("dehydration whitelist matches the snapshot", () => {
    const allowed: Array<readonly unknown[]> = [
      ["announcements", "all", "u1"],
      ["announcements", "id", "a1", "u1"],
      ["announcements", "infinite", "u1"],
      ["events", "list", "", "", "current", "start_date_asc", 1, 20],
      ["events", "id", "e1"],
      ["events", "person-games", "u1", "2026-01-01", "2026-07-01"],
      ["events", "e1", "fields"],
      ["games", "by-id", "g1"],
      ["games", "appearances", "g1"],
      ["games", "event", "e1"],
      ["teams", "person", "u1", "all"],
      ["teams", "id", "t1"],
      ["pada-pages", "page", "about"],
      ["pada-pages", "event", "slug"],
    ];
    for (const key of allowed) {
      expect([key, isPersistableQueryKey(key)]).toEqual([key, true]);
    }

    const denied: Array<readonly unknown[]> = [
      ["auth", "user"],
      ["capabilities", "u1"],
      ["teams", "roles", "u1"],
      ["events", "e1", "attendance"],
      ["events", "e1", "attendance_survey"],
      ["locations", "all"],
      ["home-bootstrap", "u1", "2026-01-01", "2026-07-01"],
      ["diagnostics"],
      [42, "x"],
    ];
    for (const key of denied) {
      expect([key, isPersistableQueryKey(key)]).toEqual([key, false]);
    }
  });

  it("never dehydrates errored or pending queries", () => {
    const key = ["events", "id", "e1"];
    expect(shouldDehydrateQueryForCache({ state: { status: "success" }, queryKey: key })).toBe(true);
    expect(shouldDehydrateQueryForCache({ state: { status: "error" }, queryKey: key })).toBe(false);
    expect(shouldDehydrateQueryForCache({ state: { status: "pending" }, queryKey: key })).toBe(false);
    expect(
      shouldDehydrateQueryForCache({ state: { status: "success" }, queryKey: ["teams", "roles", "u1"] }),
    ).toBe(false);
  });
});

describe("freshness policy table (plan §10.1)", () => {
  it("STALE_TIME matches the snapshot", () => {
    expect(STALE_TIME).toEqual({
      user: DAY,
      auth: 15 * MINUTE,
      capabilities: 12 * HOUR,

      events: 10 * MINUTE,
      schedule: HOUR,
      upcomingEvents: 10 * MINUTE,
      pastEvents: HOUR,
      eventDetail: 30 * MINUTE,
      eventFields: DAY,
      eventProse: 7 * DAY,
      game: 15 * MINUTE,
      gamePast: HOUR,
      standings: 5 * MINUTE,
      bracket: 5 * MINUTE,
      personGames: 5 * MINUTE,

      teams: 6 * HOUR,
      roster: 12 * HOUR,
      teamDetail: 12 * HOUR,
      teamStats: 6 * HOUR,
      scheduleExport: 6 * HOUR,

      announcements: 15 * MINUTE,
      articles: 15 * MINUTE,

      attendance: 0,
      attendanceSurvey: 15 * MINUTE,
      practices: 6 * HOUR,

      locations: DAY,

      dashboard: 2 * MINUTE,

      padaPage: 7 * DAY,
    });
  });

  it("live/today override forces staleTime 0", () => {
    expect(STALE_TIME.personGames).toBeGreaterThan(0);
    expect(liveStaleTime(true, STALE_TIME.personGames)).toBe(0);
    expect(liveStaleTime(false, STALE_TIME.personGames)).toBe(STALE_TIME.personGames);
  });
});

describe("live policy (plan §10.3)", () => {
  const now = new Date(2026, 5, 15, 14, 0, 0);

  it("treats in-progress and today's scheduled games as live", () => {
    expect(isLiveGame(game({ status: "in_progress" }), now)).toBe(true);
    expect(isLiveGame(game({ status: "scheduled", startDate: new Date(2026, 5, 15, 18, 0).toISOString() }), now)).toBe(true);
    expect(isLiveGame(game({ status: "scheduled", startDate: new Date(2026, 5, 16, 9, 0).toISOString() }), now)).toBe(false);
    expect(isLiveGame(game({ status: "completed", startDate: new Date(2026, 5, 15, 9, 0).toISOString() }), now)).toBe(false);
    expect(isLiveGame(null, now)).toBe(false);
  });

  it("hasLiveGames drives staleTime 0 and polling", () => {
    const live = game({ status: "in_progress" });
    const future = game({ status: "scheduled", startDate: new Date(2026, 5, 20, 9, 0).toISOString() });
    expect(hasLiveGames([future, live], now)).toBe(true);
    expect(hasLiveGames([future], now)).toBe(false);
    expect(hasLiveGames(undefined, now)).toBe(false);
    expect(livePollInterval(true)).toBe(LIVE_POLL_INTERVAL_MS);
    expect(livePollInterval(false)).toBe(false);
    expect(livePollInterval(false, 1000)).toBe(1000);
    expect(LIVE_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(20_000);
    expect(LIVE_POLL_INTERVAL_MS).toBeLessThanOrEqual(30_000);
  });

  it("classifies past games for past TTLs", () => {
    expect(isPastGame(game({ status: "completed" }), now)).toBe(true);
    expect(isPastGame(game({ status: "cancelled" }), now)).toBe(true);
    expect(isPastGame(game({ status: "scheduled", startDate: new Date(2026, 5, 14, 18, 0).toISOString() }), now)).toBe(true);
    expect(isPastGame(game({ status: "scheduled", startDate: new Date(2026, 5, 15, 18, 0).toISOString() }), now)).toBe(false);
    expect(isPastGame(game({ status: "scheduled", startDate: new Date(2026, 5, 16, 9, 0).toISOString() }), now)).toBe(false);
    expect(isSameLocalDay(new Date(2026, 5, 15, 23, 59), now)).toBe(true);
    expect(isSameLocalDay(new Date(2026, 5, 16, 0, 1), now)).toBe(false);
  });
});

describe("pull-to-refresh (plan §10.2)", () => {
  it("refetches only stale active queries", async () => {
    const refetchQueries = jest.fn(async () => []);
    const fakeClient = { refetchQueries } as unknown as QueryClient;

    await refreshStale(fakeClient, [queryKeys.events.byId("e1"), ["events", "person-games"]]);

    expect(refetchQueries).toHaveBeenCalledTimes(2);
    expect(refetchQueries).toHaveBeenNthCalledWith(1, {
      queryKey: queryKeys.events.byId("e1"),
      stale: true,
      type: "active",
    });
    expect(refetchQueries).toHaveBeenNthCalledWith(2, {
      queryKey: ["events", "person-games"],
      stale: true,
      type: "active",
    });
  });
});

describe("live.poll telemetry (plan §5.1/§10.3)", () => {
  it("emits live.poll when a polling query completes a fetch", async () => {
    await queryClient.prefetchQuery({
      queryKey: ["invariants", "live-poll"],
      queryFn: async () => ({ ok: true }),
      staleTime: 0,
      refetchInterval: LIVE_POLL_INTERVAL_MS,
    } as PrefetchOptions);

    expect(trackPerfMock).toHaveBeenCalledWith(
      "live.poll",
      expect.objectContaining({ attrs: expect.objectContaining({ key: "invariants", ok: true }) }),
    );
    queryClient.removeQueries({ queryKey: ["invariants", "live-poll"] });
  });

  it("does not emit live.poll when polling is inactive or resolves false", async () => {
    trackPerfMock.mockClear();

    await queryClient.prefetchQuery({
      queryKey: ["invariants", "no-poll"],
      queryFn: async () => ({ ok: true }),
      staleTime: 0,
    });
    await queryClient.prefetchQuery({
      queryKey: ["invariants", "poll-false"],
      queryFn: async () => ({ ok: true }),
      staleTime: 0,
      refetchInterval: () => false,
    } as PrefetchOptions);

    const livePolls = trackPerfMock.mock.calls.filter(([metric]: unknown[]) => metric === "live.poll");
    expect(livePolls).toHaveLength(0);
    queryClient.removeQueries({ queryKey: ["invariants"] });
  });
});

describe("static guardrails", () => {
  it("does not use refetchOnMount: 'always' outside the live-attendance hook", () => {
    const root = process.cwd();
    const offenders: string[] = [];
    for (const dir of ["app", "components", "hooks", "lib", "services", "store"]) {
      const abs = path.join(root, dir);
      if (!fs.existsSync(abs)) continue;
      for (const file of walkSourceFiles(abs)) {
        const content = fs.readFileSync(file, "utf8");
        if (/refetchOnMount\s*:\s*["']always["']/.test(content)) {
          const rel = path.relative(root, file).replace(/\\/g, "/");
          if (rel !== "hooks/api/useEventsApi.ts") offenders.push(rel);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the only always-refetch query is attendance", () => {
    const file = path.join(process.cwd(), "hooks", "api", "useEventsApi.ts");
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const index = lines.findIndex((line) => /refetchOnMount\s*:\s*["']always["']/.test(line));
    expect(index).toBeGreaterThan(0);
    const context = lines.slice(Math.max(0, index - 12), index + 1).join("\n");
    expect(context).toContain("useGameAppearances");
  });
});
