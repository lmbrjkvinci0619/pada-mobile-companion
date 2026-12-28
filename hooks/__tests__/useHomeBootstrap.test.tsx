import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor, act } from "@testing-library/react-native";

jest.mock("@/lib/edge", () => ({ invokeEdge: jest.fn() }));
jest.mock("@/services/auth", () => ({ getValidAccessToken: jest.fn(async () => "ts-token") }));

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

import { invokeEdge } from "@/lib/edge";
import { getValidAccessToken } from "@/services/auth";
import { queryKeys } from "@/lib/queryKeys";
import {
  seedHomeBootstrap,
  useHomeBootstrap,
  type HomeBootstrapPayload,
} from "@/hooks/api/useHomeBootstrap";

const invokeMock = invokeEdge as jest.Mock;
const tokenMock = getValidAccessToken as jest.Mock;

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
  tokenMock.mockResolvedValue("ts-token");
  mockPathname = "/";
  mockColdStart = { ready: true, target: null };
});

describe("seedHomeBootstrap", () => {
  it("seeds the exact query keys Home and Schedule read", () => {
    const client = makeClient();
    seedHomeBootstrap(client, "u1", payload);

    expect(client.getQueryData(queryKeys.announcements.all("u1"))).toEqual(payload.announcements!.data);
    expect(client.getQueryData(queryKeys.events.listFiltered(payload.eventsParams))).toEqual(
      payload.events!.data,
    );
    expect(client.getQueryData(queryKeys.teams.byPerson("u1", false))).toEqual(payload.teams!.data);
    expect(client.getQueryData(queryKeys.events.personGames("u1", RANGE.from, RANGE.to))).toEqual(
      payload.games,
    );
  });

  it("ignores payloads for a different person or missing sections", () => {
    const client = makeClient();
    seedHomeBootstrap(client, "u2", payload);
    expect(client.getQueryData(queryKeys.announcements.all("u2"))).toBeUndefined();

    seedHomeBootstrap(client, "u1", {
      ...payload,
      announcements: null,
      teams: null,
      events: null,
      games: [],
    });
    expect(client.getQueryData(queryKeys.announcements.all("u1"))).toBeUndefined();
    expect(client.getQueryData(queryKeys.teams.byPerson("u1", false))).toBeUndefined();
  });

  it("skips partial sections and null games instead of seeding empty data", () => {
    const client = makeClient();
    seedHomeBootstrap(client, "u1", {
      ...payload,
      games: null,
      partialErrors: ["events", "games"],
    });

    expect(client.getQueryData(queryKeys.announcements.all("u1"))).toEqual(payload.announcements!.data);
    expect(client.getQueryData(queryKeys.teams.byPerson("u1", false))).toEqual(payload.teams!.data);
    expect(client.getQueryData(queryKeys.events.listFiltered(payload.eventsParams))).toBeUndefined();
    expect(
      client.getQueryData(queryKeys.events.personGames("u1", RANGE.from, RANGE.to)),
    ).toBeUndefined();

    const nullGamesClient = makeClient();
    seedHomeBootstrap(nullGamesClient, "u1", { ...payload, games: null });
    expect(
      nullGamesClient.getQueryData(queryKeys.events.personGames("u1", RANGE.from, RANGE.to)),
    ).toBeUndefined();
  });
});

describe("useHomeBootstrap", () => {
  it("makes one aggregated request and seeds the cache", async () => {
    const client = makeClient();
    invokeMock.mockResolvedValue({ data: payload, error: null });

    const { result } = await renderHook(
      () => useHomeBootstrap("u1", RANGE),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("home-bootstrap", {
      topscoreToken: "ts-token",
      range: RANGE,
    });
    expect(client.getQueryData(queryKeys.announcements.all("u1"))).toEqual(payload.announcements!.data);
    expect(client.getQueryData(queryKeys.events.personGames("u1", RANGE.from, RANGE.to))).toEqual(
      payload.games,
    );
  });

  it("resolves to null on edge failure so Home falls back to its hooks", async () => {
    const client = makeClient();
    invokeMock.mockResolvedValue({ data: null, error: new Error("edge down") });

    const { result } = await renderHook(
      () => useHomeBootstrap("u1", RANGE),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(client.getQueryData(queryKeys.announcements.all("u1"))).toBeUndefined();
  });

  it("returns null without calling the edge function when signed out", async () => {
    const client = makeClient();
    tokenMock.mockResolvedValue(null);

    const { result } = await renderHook(
      () => useHomeBootstrap("u1", RANGE),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("waits for deep-link detection and skips bootstrap when launching into a target screen", async () => {
    const client = makeClient();
    invokeMock.mockResolvedValue({ data: payload, error: null });

    mockColdStart = { ready: false, target: null };
    const { result, rerender } = await renderHook(
      () => useHomeBootstrap("u1", RANGE),
      { wrapper: wrapperFor(client) },
    );
    expect(invokeMock).not.toHaveBeenCalled();

    await act(async () => {
      mockColdStart = { ready: true, target: { target: "game", id: "g1", href: "/games/g1" } };
      mockPathname = "/games/g1";
      rerender({});
    });
    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe("idle");

    // Navigating to a tab root enables bootstrap again.
    await act(async () => {
      mockPathname = "/";
      rerender({});
    });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
  });
});
