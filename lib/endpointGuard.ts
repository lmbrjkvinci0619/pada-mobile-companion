import { getEndpointRecord } from "@/lib/endpointCatalog";

/**
 * Synchronous sanity check against the static endpoint catalog.
 *
 * Deliberately performs NO network I/O: the previous implementation fetched
 * /api/help per call and then discarded the result anyway (its only failure
 * path logged and continued), so it added latency while providing no real
 * protection. Instead we warn loudly in development when a call site targets
 * an endpoint known to be deprecated or unverified, and stay silent in
 * production.
 */
export function ensureEndpoint(endpoint: string, method: "GET" | "POST"): void {
  if (!__DEV__) return;

  const normalized = endpoint.split("?")[0];
  const record = getEndpointRecord(normalized, method);

  if (!record) {
    console.warn(`[endpointGuard] ${method} ${normalized} is not in the endpoint catalog (unverified).`);
    return;
  }
  if (record.status === "DEPRECATED") {
    console.warn(`[endpointGuard] ${method} ${normalized} is marked DEPRECATED — this call will likely fail.`);
  } else if (record.status === "SPECULATIVE") {
    console.warn(`[endpointGuard] ${method} ${normalized} is SPECULATIVE (unverified against a live server).`);
  }
}
