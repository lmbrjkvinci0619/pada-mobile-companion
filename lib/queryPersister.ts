import AsyncStorage from "@react-native-async-storage/async-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { PersistQueryClientOptions } from "@tanstack/react-query-persist-client";

/**
 * Offline cache.
 *
 * The app is mostly read-only TopScore data, so a cold start with no network
 * used to show empty screens. Persisting successful queries to AsyncStorage
 * lets the last known schedule, teams and profile render immediately while a
 * refresh runs in the background.
 *
 * Only successful queries are dehydrated, and anything user-scoped is dropped
 * on sign-out (see `clearPersistedQueries`). The persister is keyed by nothing
 * user-specific on purpose — the cache is cleared on logout, and the auth store
 * wipes it when the signed-in user changes.
 */

export const QUERY_CACHE_KEY = "padahub_query_cache";

/**
 * A persisted snapshot is a fallback for "opened the app offline", not a
 * correctness mechanism: one day keeps it useful across a normal day of use
 * without serving genuinely stale data for long.
 */
const PERSISTED_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const asyncStoragePersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: QUERY_CACHE_KEY,
  throttleTime: 1500,
});

export const persistOptions: Omit<PersistQueryClientOptions, "queryClient"> = {
  persister: asyncStoragePersister,
  maxAge: PERSISTED_CACHE_MAX_AGE_MS,
  // Never restore a server-side error as if it were data.
  dehydrateOptions: {
    shouldDehydrateQuery: (query) => query.state.status === "success",
  },
};

export async function clearPersistedQueries(): Promise<void> {
  try {
    await asyncStoragePersister.removeClient();
  } catch {
    // Nothing persisted.
  }
}
