/**
 * Home request budget (plan §1.2 / §11.3).
 *
 * Home's cold-open request count must stay inside budget:
 *   - bootstrap path: exactly 1 edge call (`home-bootstrap`), 0 direct
 *     TopScore/announcements service calls while the seed is fresh;
 *   - fallback path (bootstrap fails): ≤ 4 direct service calls
 *     (person-games, events, announcements, teams — teams shared with
 *     `useUserTeamIds`).
 */

jest.mock("@/lib/edge", () => ({ invokeEdge: jest.fn() }));
jest.mock("@/services/auth", () => ({ getValidAccessToken: jest.fn(async () => "ts-token") }));

jest.mock("@/store/authStore", () => ({
  useAuthStore: jest.fn(() => ({ user: { id: "u1" } })),
}));

jest.mock("@/services/announcements", () => ({
  fetchAnnouncements: jest.fn(),
}));

jest.mock("@/services/api/events", () => ({
  fetchEvents: jest.fn(),
  fetchPersonGames: jest.fn(),
  fetchPersonEvents: jest.fn(),
}));

jest.mock("@/services/api/teams", () => ({
  fetchTeams: jest.fn(),
  fetchTeam: jest.fn(),
  fetchTeamRoster: jest.fn(),
}));

jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
  fetch: jest.fn(async () => ({ isConnected: true })),
}));

let mockPathname = "/";
let mockColdStart: { ready: boolean; target: { target: string; id: string; href: string } | null } = {
  ready: true,
  target: null,
};

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

jest.mock("@/lib/deepLink", () => {
  const actual = jest.requireActual("@/lib/deepLink");
  return {
    ...actual,
    useColdStartDeepLink: () => mockColdStart,
  };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import { invokeEdge } from "@/lib/edge";
import { fetchAnnouncements } from "@/services/announcements";
import { fetchEvents, fetchPersonGames } from "@/services/api/events";
import { fetchTeams } from "@/services/api/teams";
import { useHomeBootstrap, type HomeBootstrapPayload } from "@/hooks/api/useHomeBootstrap";
import { useEvents, usePersonGames } from "@/hooks/api/useEventsApi";
import { useAnnouncements } from "@/hooks/api/useAnnouncementsApi";
import { useTeams, useUserTeamIds } from "@/hooks/api/useTeamsApi";

const invokeMock = invokeEdge as jest.Mock;
const announcementsMock = fetchAnnouncements as jest.Mock;
const eventsMock = fetchEvents as jest.Mock;
const personGamesMock = fetchPersonGames as jest.Mock;
const teamsMock = fetchTeams as jest.Mock;

const RANGE = { from: "2026-01-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" };

const payload: HomeBootstrapPayload = {
  personId: "u1",
  generatedAt: "2026-12-20T12:00:00.000Z",
  range: RANGE,
  eventsParams: { start: "current", orderBy: "start_date_asc", page: 1, perPage: 20 },
  announcements: { data: [{ id: "a1", title: "Hello" } as never] },
  teams: { data: [{ id: "t1", name: "Disc Docs" } as never] },
  events: { data: [{ id: "e1", title: "League" } as never] },
  games: [{ id: "g1", title: "Game" } as never],
  nextGame: { id: "g1", title: "Game" } as never,
  upcomingGames: [],
  recentGames: [],
  live: false,
};

/**
 * Mirrors the hook set `app/(tabs)/index.tsx` mounts: one bootstrap query
 * seeding the exact keys, fallback hooks paused until it settles.
 */
function useHomeData(userId: string | undefined) {
  const bootstrap = useHomeBootstrap(userId, RANGE);
  const settled = !userId || !bootstrap.isPending;
  const games = usePersonGames(userId, RANGE, { enabled: settled && !!userId });
  const events = useEvents(
    { start: "current", orderBy: "start_date_asc", perPage: 20, fields: "lite" },
    { enabled: settled },
  );
  const announcements = useAnnouncements(userId ?? "", { enabled: settled && !!userId });
  const teams = useTeams({ personId: userId, perPage: 100 }, { enabled: settled && !!userId });
  useUserTeamIds(settled);
  return { bootstrap, games, events, announcements, teams };
}

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  announcementsMock.mockReset().mockResolvedValue({ data: [] });
  eventsMock.mockReset().mockResolvedValue({ data: [], pagination: { total: 0 } });
  personGamesMock.mockReset().mockResolvedValue([]);
  teamsMock.mockReset().mockResolvedValue({ data: [], pagination: { total: 0 } });
  mockPathname = "/";
  mockColdStart = { ready: true, target: null };
});

describe("Home request budget", () => {
  it("bootstrap path: exactly one edge request and zero direct service calls", async () => {
    invokeMock.mockResolvedValue({ data: payload, error: null });
    const client = makeClient();

    const { result } = await renderHook(() => useHomeData("u1"), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.bootstrap.isSuccess).toBe(true));
    await waitFor(() =>
      expect(
        result.current.games.isSuccess &&
          result.current.events.isSuccess &&
          result.current.announcements.isSuccess &&
          result.current.teams.isSuccess,
      ).toBe(true),
    );

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("home-bootstrap", { topscoreToken: "ts-token", range: RANGE });
    expect(personGamesMock).not.toHaveBeenCalled();
    expect(eventsMock).not.toHaveBeenCalled();
    expect(announcementsMock).not.toHaveBeenCalled();
    expect(teamsMock).not.toHaveBeenCalled();
  });

  it("fallback path: at most four direct service calls, teams fetched once", async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error("edge down") });
    const client = makeClient();

    const { result } = await renderHook(() => useHomeData("u1"), { wrapper: wrapperFor(client) });

    await waitFor(() =>
      expect(
        result.current.games.isSuccess &&
          result.current.events.isSuccess &&
          result.current.announcements.isSuccess &&
          result.current.teams.isSuccess,
      ).toBe(true),
    );

    const total = personGamesMock.mock.calls.length + eventsMock.mock.calls.length + announcementsMock.mock.calls.length + teamsMock.mock.calls.length;
    expect(total).toBeLessThanOrEqual(4);
    // The shared teams query backs both `useTeams` and `useUserTeamIds`.
    expect(teamsMock).toHaveBeenCalledTimes(1);
  });
});
