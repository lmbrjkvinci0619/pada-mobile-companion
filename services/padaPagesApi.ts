import { invokeEdge } from "@/lib/edge";

/**
 * Client wrapper around the `pada-pages` edge function (plan §7.4).
 *
 * Snapshots of pada.org static pages + event prose, sanitized server-side and
 * stored in `pada_org_pages`. Every failure resolves to `null` so callers can
 * fall back to a live fetch / InAppBrowser.
 */

export interface PadaPageSnapshot {
  title: string | null;
  contentHtml: string;
  extractedText: string;
  fetchedAt: string;
  source?: string;
}

function makeAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

async function fetchSnapshot(
  kind: "page" | "event",
  slug: string,
  signal?: AbortSignal,
): Promise<PadaPageSnapshot | null> {
  if (!slug) return null;
  if (signal?.aborted) throw makeAbortError();
  const edgePromise = signal
    ? invokeEdge<Partial<PadaPageSnapshot> & { error?: string }>(
        "pada-pages",
        { kind, slug },
        { signal },
      )
    : invokeEdge<Partial<PadaPageSnapshot> & { error?: string }>("pada-pages", { kind, slug });
  let result;
  if (signal) {
    let onAbort: (() => void) | null = null;
    try {
      result = await Promise.race([
        edgePromise,
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(makeAbortError());
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  } else {
    result = await edgePromise;
  }
  const { data, error } = result;
  if (signal?.aborted) throw makeAbortError();
  if (error || !data || data.error) return null;
  if (typeof data.contentHtml !== "string") return null;
  return {
    title: typeof data.title === "string" ? data.title : null,
    contentHtml: data.contentHtml,
    extractedText: typeof data.extractedText === "string" ? data.extractedText : "",
    fetchedAt: typeof data.fetchedAt === "string" ? data.fetchedAt : new Date().toISOString(),
    source: typeof data.source === "string" ? data.source : undefined,
  };
}

/** Snapshot of a static pada.org page (slug allowlisted server-side). */
export function fetchPadaPage(slug: string, signal?: AbortSignal): Promise<PadaPageSnapshot | null> {
  return fetchSnapshot("page", slug, signal);
}

/** Snapshot of the event prose CMS area on a pada.org event page. */
export function fetchEventProseSnapshot(slug: string, signal?: AbortSignal): Promise<PadaPageSnapshot | null> {
  return fetchSnapshot("event", slug, signal);
}
