import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/queryKeys";
import { invokeEdge } from "@/lib/edge";
import { getValidAccessToken } from "@/services/auth";
import { livePollInterval } from "@/lib/live";
import { useColdStartDeepLink } from "@/lib/deepLink";
import * as ExpoRouter from "expo-router";
import type { Announcement, Event, Team } from "@/types";

/**
 * Single aggregated Home request (plan §8.1).
 *
 * The edge function returns sections shaped like the existing client query
 * values. `seedHomeBootstrap` writes them into the exact query keys Home and
 * Schedule already use and marks them fresh, so those hooks read the seeded
 * cache without firing duplicate requests. When the edge call fails the hook
 * resolves to `null` and Home falls back to the Phase 1 hook set.
 */

export interface HomeBootstrapPayload {
  personId: string;
  generatedAt: string;
  range: { from: string; to: string };
  eventsParams: { start: "current"; orderBy: "start_date_asc"; page: 1; perPage: 20 };
  announcements: { data: Announcement[]; pagination?: Record<string, unknown> } | null;
  teams: { data: Team[]; pagination?: Record<string, unknown> } | null;
  events: { data: Event[]; pagination?: Record<string, unknown> } | null;
  games: Event[] | null;
  nextGame: Event | null;
  upcomingGames: Event[];
  recentGames: Event[];
  live: boolean;
  partialErrors?: string[];
  source?: string;
  stale?: boolean;
  fetchedAt?: string;
}

export const HOME_BOOTSTRAP_STALE_MS = 45_000;

export function seedHomeBootstrap(
  queryClient: QueryClient,
  userId: string,
  payload: HomeBootstrapPayload,
): void {
  if (!userId || payload.personId !== userId) return;
  const partial = new Set(payload.partialErrors ?? []);
  if (!partial.has("announcements") && payload.announcements && Array.isArray(payload.announcements.data)) {
    queryClient.setQueryData(queryKeys.announcements.all(userId), payload.announcements.data);
  }
  if (!partial.has("events") && payload.events && Array.isArray(payload.events.data)) {
    queryClient.setQueryData(queryKeys.events.listFiltered(payload.eventsParams), payload.events.data);
  }
  if (!partial.has("teams") && payload.teams && Array.isArray(payload.teams.data)) {
    queryClient.setQueryData(queryKeys.teams.byPerson(userId, false), payload.teams.data);
  }
  if (!partial.has("games") && Array.isArray(payload.games) && payload.range) {
    queryClient.setQueryData(
      queryKeys.events.personGames(payload.personId, payload.range.from, payload.range.to),
      payload.games,
    );
  }
}

const usePathnameHook = (ExpoRouter as { usePathname?: () => string }).usePathname;

function isTabRootPath(pathname: string): boolean {
  const normalized = pathname.replace(/^\/\(tabs\)/, "") || "/";
  return (
    normalized === "/" ||
    normalized === "/teams" ||
    normalized === "/schedule" ||
    normalized === "/profile"
  );
}

export function useHomeBootstrap(userId: string | undefined, range: { from: string; to: string }) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.home.bootstrap(userId ?? "", range.from, range.to);
  // Cold-start deep link fast path (plan §8.6): when the app launches into a
  // target screen (push or URL), Home bootstrap waits until a tab root is
  // actually visited. Detection resolves in a few ms.
  const coldStart = useColdStartDeepLink();
  const pathname = usePathnameHook ? usePathnameHook() : "/";
  const skipForDeepLink = coldStart.target !== null && !isTabRootPath(pathname);
  const enabled = !!userId && coldStart.ready && !skipForDeepLink;

  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!userId) return null;
      let token: string | null = null;
      try {
        token = await getValidAccessToken();
      } catch {
        token = null;
      }
      if (!token) return null;

      const { data, error } = await invokeEdge<HomeBootstrapPayload & { error?: string }>("home-bootstrap", {
        topscoreToken: token,
        range,
      });
      if (signal.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      if (error || !data || data.error || data.personId !== userId) return null;
      seedHomeBootstrap(queryClient, userId, data);
      return data as HomeBootstrapPayload;
    },
    enabled,
    retry: 1,
    staleTime: (query) => (query.state.data?.live ? 0 : HOME_BOOTSTRAP_STALE_MS),
    refetchInterval: (query) => livePollInterval(Boolean(query.state.data?.live)),
  });
}
