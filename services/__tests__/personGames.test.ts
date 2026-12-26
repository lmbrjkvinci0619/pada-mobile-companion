jest.mock("@/services/api/cached", () => ({
  tryCachedResource: jest.fn(async () => null),
}));

const mockGetWithMeta = jest.fn();

jest.mock("@/lib/apiClient", () => {
  const actual = jest.requireActual("@/lib/apiClient");
  return {
    ...actual,
    apiClient: { getWithMeta: (...args: unknown[]) => mockGetWithMeta(...args) },
  };
});

import { fetchPersonGames } from "@/services/api/events";

const PER_PAGE = 100;

function rawGame(id: number) {
  return {
    id,
    home_team_name: `Home ${id}`,
    away_team_name: `Away ${id}`,
    start_date: "2026-06-01",
    start_time: "18:00",
    status: "scheduled",
  };
}

function pageRows(page: number, length: number) {
  return Array.from({ length }, (_, i) => rawGame(page * 1000 + i));
}

beforeEach(() => {
  mockGetWithMeta.mockReset();
});

describe("fetchPersonGames paging", () => {
  it("fetches page 1 first, then remaining pages in parallel within the concurrency cap", async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    mockGetWithMeta.mockImplementation(async (path: string) => {
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? "1");
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 60));
      inFlight--;
      if (page === 1) return { data: pageRows(1, PER_PAGE), count: 500 };
      return { data: pageRows(page, PER_PAGE), count: 500 };
    });

    const games = await fetchPersonGames("p1");

    expect(games).toHaveLength(500);
    // Pages 2-5 are fetched with bounded workers (max 3), never 4+ at once.
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    // Page 1 must be the first request (it supplies the total count).
    const firstPath = mockGetWithMeta.mock.calls[0][0] as string;
    expect(firstPath).toContain("page=1");
    expect(new Set(games.map((g) => g.id)).size).toBe(500);
  });

  it("stops assembling at a short page and slices to the server count", async () => {
    mockGetWithMeta.mockImplementation(async (path: string) => {
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? "1");
      if (page === 1) return { data: pageRows(1, PER_PAGE), count: 430 };
      if (page === 2) return { data: pageRows(2, PER_PAGE), count: 430 };
      return { data: pageRows(page, 20), count: 430 };
    });

    const games = await fetchPersonGames("p1", { maxPages: 5 });
    // count 430 => pages 2..5 requested; short page 3 (20) ends assembly at 220.
    expect(games).toHaveLength(220);
  });

  it("slices the result to the reported count", async () => {
    mockGetWithMeta.mockImplementation(async (path: string) => {
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? "1");
      if (page === 1) return { data: pageRows(1, PER_PAGE), count: 150 };
      return { data: pageRows(page, 100), count: 150 };
    });

    const games = await fetchPersonGames("p1");
    expect(games).toHaveLength(150);
  });

  it("does not fetch further pages when count fits in one page", async () => {
    mockGetWithMeta.mockResolvedValueOnce({ data: pageRows(1, 12), count: 12 });
    const games = await fetchPersonGames("p1");
    expect(games).toHaveLength(12);
    expect(mockGetWithMeta).toHaveBeenCalledTimes(1);
  });
});
