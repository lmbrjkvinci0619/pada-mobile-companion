export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
}

const MAX_CACHE_ENTRIES = 200;

let cacheUserContext: string | null = null;

function normalizePath(path: string): string {
  const qIdx = path.indexOf("?");
  const rawPath = qIdx === -1 ? path : path.slice(0, qIdx);
  const queryString = qIdx === -1 ? "" : path.slice(qIdx + 1);
  const normalizedPath = rawPath.endsWith("/") && rawPath.length > 1
    ? rawPath.slice(0, -1)
    : rawPath;
  const queryPart = queryString ? `?${queryString.split("&").sort().join("&")}` : "";
  return `${normalizedPath}${queryPart}`;
}

function keyParts(key: string): [string, string, string, string] | null {
  try {
    const parts = JSON.parse(key) as unknown;
    if (Array.isArray(parts) && parts.length === 4) {
      return parts as [string, string, string, string];
    }
    return null;
  } catch {
    return null;
  }
}

const cache = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

function evictIfNeeded(): void {
  while (cache.size >= MAX_CACHE_ENTRIES) {
    // Map iteration order is insertion order — evict the oldest entry.
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

export class CacheManager {
  static setUserContext(userHash: string | null): void {
    if (cacheUserContext !== userHash) {
      cache.clear();
    }
    cacheUserContext = userHash;
  }

  static getUserContext(): string | null {
    return cacheUserContext;
  }

  /**
   * @param variant distinguishes raw vs unwrapped responses for the same path,
   *                so a getRaw() call can never consume a get() cache entry.
   */
  static getCacheKey(path: string, method: string, variant: "raw" | "data" = "data"): string {
    return JSON.stringify([method, variant, cacheUserContext ?? "", normalizePath(path)]);
  }

  static get<T>(key: string, ttl: number): T | null {
    const entry = cache.get(key) as CacheEntry<T> | undefined;
    if (!entry) return null;
    if (Date.now() - entry.timestamp > ttl) {
      cache.delete(key);
      return null;
    }
    return entry.data;
  }

  static set<T>(key: string, data: T, ttl: number): void {
    if (cache.has(key)) cache.delete(key);
    evictIfNeeded();
    cache.set(key, { data, timestamp: Date.now(), ttl });
  }

  /**
   * Invalidate entries whose path matches `pattern`.
   *   - exact path match:  "/api/events"      -> "/api/events", "/api/events?..."
   *   - subtree match:     "/api/events"      -> also "/api/events/123", "/api/events/show?id=1"
   * Query strings on the pattern are ignored; all query variants of a matched
   * path are invalidated.
   */
  static clear(pattern?: string): void {
    if (!pattern) {
      cache.clear();
      return;
    }
    const qIdx = pattern.indexOf("?");
    const normalized = (qIdx === -1 ? pattern : pattern.slice(0, qIdx))
      .replace(/\/+$/, "")
      .toLowerCase();
    for (const key of cache.keys()) {
      const parts = keyParts(key);
      if (!parts) continue;
      const pathPart = parts[3].split("?")[0].toLowerCase();
      if (
        pathPart === normalized ||
        pathPart.startsWith(normalized + "/")
      ) {
        cache.delete(key);
      }
    }
  }

  static getInFlight<T>(key: string): Promise<T> | undefined {
    return inFlightRequests.get(key) as Promise<T> | undefined;
  }

  static setInFlight<T>(key: string, promise: Promise<T>): void {
    inFlightRequests.set(key, promise as Promise<unknown>);
  }

  static deleteInFlight(key: string): void {
    inFlightRequests.delete(key);
  }
}
