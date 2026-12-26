import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { storage } from "@/lib/storage";
import { CACHE_CONFIG } from "@/constants/cache";
import type { PersistQueryClientOptions } from "@tanstack/react-query-persist-client";

/**
 * Offline cache.
 *
 * The app is mostly read-only TopScore data, so a cold start with no network
 * used to show empty screens. Persisting successful queries to AsyncStorage
 * lets the last known schedule, teams, announcements and game detail render
 * immediately while a refresh runs in the background.
 *
 * Only successful whitelisted queries are dehydrated, and anything user-scoped
 * is dropped on sign-out (see `clearPersistedQueries`). The persister is keyed
 * by nothing user-specific on purpose — the cache is cleared on logout, and
 * the auth store wipes it when the signed-in user changes.
 */

export const QUERY_CACHE_KEY = "padahub_query_cache";

export const PERSISTED_CACHE_MAX_AGE_MS = CACHE_CONFIG.persistedMaxAge;

const PERSIST_TOP_LEVEL = new Set(["announcements", "events", "games", "teams", "pada-pages"]);

/**
 * Prefixes that are never persisted even though they live under a persisted
 * top-level key: per-user role mirrors are re-fetched cheaply and must not
 * outlive a role change.
 */
const NEVER_PERSIST_PREFIXES: ReadonlyArray<ReadonlyArray<string>> = [
  ["teams", "roles"],
];

/**
 * Event attendance and surveys are live-scoped and always refetched.
 */
const NEVER_PERSIST_EVENT_SUBKEYS = new Set(["attendance", "attendance_survey"]);

/**
 * Selective dehydration whitelist (plan §6.1):
 *  - announcements (flat + infinite + detail)
 *  - events list / byId / description / fields / standings / bracket / person games
 *  - game byId / event + team game lists
 *  - team list / team byId / rosters / stats / standings
 *  - pada.org page snapshots (rendered offline from cache)
 * Excludes auth, capabilities, attendance, locations, diagnostics and anything
 * not explicitly listed.
 */
export function isPersistableQueryKey(queryKey: readonly unknown[]): boolean {
  const [top, second] = queryKey;
  if (typeof top !== "string" || !PERSIST_TOP_LEVEL.has(top)) return false;
  if (typeof second === "string") {
    for (const prefix of NEVER_PERSIST_PREFIXES) {
      if (prefix[0] === top && prefix[1] === second) return false;
    }
  }
  if (top === "events" && typeof queryKey[2] === "string" && NEVER_PERSIST_EVENT_SUBKEYS.has(queryKey[2])) {
    return false;
  }
  return true;
}

export function shouldDehydrateQueryForCache(query: {
  state: { status: string };
  queryKey: readonly unknown[];
}): boolean {
  return query.state.status === "success" && isPersistableQueryKey(query.queryKey);
}

export const asyncStoragePersister = createAsyncStoragePersister({
  storage,
  key: QUERY_CACHE_KEY,
  throttleTime: 3000,
});

export const persistOptions: Omit<PersistQueryClientOptions, "queryClient"> = {
  persister: asyncStoragePersister,
  maxAge: PERSISTED_CACHE_MAX_AGE_MS,
  // Never restore a server-side error as if it were data.
  dehydrateOptions: {
    shouldDehydrateQuery: (query) => shouldDehydrateQueryForCache(query),
  },
};

export async function clearPersistedQueries(): Promise<void> {
  try {
    await asyncStoragePersister.removeClient();
  } catch {
    // Nothing persisted.
  }
}
