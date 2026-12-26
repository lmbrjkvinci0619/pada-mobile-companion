import React from "react";
import { render, fireEvent } from "@testing-library/react-native";

const mockUseGameAppearances = jest.fn();
const mockUseTeamRoster = jest.fn();

jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Image: (props: Record<string, unknown>) => React.createElement(View, props),
  };
});

jest.mock("@/hooks/useApi", () => ({
  useGameAppearances: (...args: unknown[]) => mockUseGameAppearances(...args),
  useTeamRoster: (...args: unknown[]) => mockUseTeamRoster(...args),
}));

jest.mock("@/lib/tokens", () => ({
  useColors: () =>
    new Proxy(
      {},
      {
        get: () => "#123456",
      },
    ),
}));

jest.mock("@/components/ui/FreshnessPill", () => ({
  FreshnessPill: () => null,
}));

jest.mock("@/components/ui/Skeleton", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Skeleton: (props: Record<string, unknown>) => React.createElement(View, { testID: "skeleton", ...props }),
  };
});

jest.mock("@/components/ui/Avatar", () => ({
  Avatar: () => null,
}));

import { GameAttendance } from "@/components/GameAttendance";
import type { Event, TeamMember } from "@/types";

const game = {
  id: "g1",
  type: "game",
  title: "Game",
  status: "scheduled",
  eventId: "e1",
  teamId: "t-home",
  opponentId: "t-away",
  startDate: "2026-06-01T18:00:00Z",
} as Event;

const roster: TeamMember[] = [
  { id: "m1", personId: "p1", firstName: "Ada", lastName: "Lovelace", role: "player" },
  { id: "m2", personId: "p2", firstName: "Grace", lastName: "Hopper", role: "player" },
];

function appearancesQuery(enabled: boolean) {
  return {
    data: enabled
      ? [
          { personId: "p1", isAttending: true, status: "attending" },
          { personId: "p2", isAttending: false, status: "declined" },
        ]
      : [],
    isLoading: false,
    isFetching: false,
    isError: false,
    dataUpdatedAt: enabled ? Date.now() : 0,
  };
}

beforeEach(() => {
  mockUseGameAppearances.mockReset();
  mockUseTeamRoster.mockReset();
  mockUseGameAppearances.mockImplementation((_id: string, opts?: { enabled?: boolean }) =>
    appearancesQuery(Boolean(opts?.enabled)),
  );
  mockUseTeamRoster.mockReturnValue({ data: [], isLoading: false });
});

describe("GameAttendance", () => {
  it("does not request attendance while collapsed", async () => {
    const r = await render(<GameAttendance game={game} roster={roster} />);

    expect(mockUseGameAppearances).toHaveBeenCalledWith("g1", { enabled: false });
    // Roster prop supplied: no roster fetch, and no teamId passed down.
    expect(mockUseTeamRoster.mock.calls[0][2]).toEqual({ enabled: false });
    expect(r.queryByText(/going/)).toBeNull();
  });

  it("enables attendance on expand and shows only roster-matched attendees", async () => {
    const r = await render(<GameAttendance game={game} roster={roster} />);

    await fireEvent.press(r.getByRole("button"));

    expect(mockUseGameAppearances).toHaveBeenLastCalledWith("g1", { enabled: true });
    expect(r.getByText("Ada L.")).toBeTruthy();
    expect(r.getByText("Grace H.")).toBeTruthy();
    expect(r.getByText(/1 going/)).toBeTruthy();
    expect(r.getByText(/1 out/)).toBeTruthy();
  });

  it("ignores appearance rows for people outside the viewer's roster", async () => {
    mockUseGameAppearances.mockImplementation(() => ({
      data: [
        { personId: "p1", isAttending: true, status: "attending" },
        { personId: "opponent-1", isAttending: true, status: "attending" },
      ],
      isLoading: false,
      isFetching: false,
      isError: false,
      dataUpdatedAt: Date.now(),
    }));

    const r = await render(<GameAttendance game={game} roster={roster} teamId="t-home" />);
    await fireEvent.press(r.getByRole("button"));

    expect(r.getByText("Ada L.")).toBeTruthy();
    expect(r.queryByText(/opponent-1/)).toBeNull();
    expect(r.getByText(/1 going/)).toBeTruthy();
  });

  it("fetches the roster for its own team only when no roster prop is passed", async () => {
    mockUseTeamRoster.mockReturnValue({ data: roster, isLoading: false });
    const r = await render(<GameAttendance game={game} teamId="t-home" />);

    expect(mockUseTeamRoster).toHaveBeenCalledTimes(1);
    expect(mockUseTeamRoster).toHaveBeenCalledWith(
      "t-home",
      { eventId: "e1" },
      { enabled: true },
    );
    expect(r.getByRole("button")).toBeTruthy();
  });

  it("renders nothing when the roster is empty", async () => {
    mockUseTeamRoster.mockReturnValue({ data: [], isLoading: false });
    const r = await render(<GameAttendance game={game} teamId="t-home" />);
    expect(r.queryByRole("button")).toBeNull();
  });
});
