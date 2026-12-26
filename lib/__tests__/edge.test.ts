jest.mock("@/constants/config", () => ({
  API_URL: "https://api.test",
  API_KEY: "test-key",
}));
jest.mock("@/lib/perf", () => ({ trackPerf: jest.fn() }));

import { trackPerf } from "@/lib/perf";
import { invokeEdge, isApiConfigured } from "../edge";

const trackPerfMock = trackPerf as jest.Mock;
const fetchMock = jest.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function abortableFetch(): jest.Mock {
  return jest.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    });
  });
}

describe("invokeEdge", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reports configuration state", () => {
    expect(isApiConfigured()).toBe(true);
  });

  it("posts JSON with the API key and emits one telemetry event", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { ok: true } }));

    const result = await invokeEdge<{ data: { ok: boolean } }>("home-bootstrap", { a: 1 });

    expect(result).toEqual({ data: { data: { ok: true } }, error: null });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.test/v1/home-bootstrap",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          apikey: "test-key",
          Authorization: "Bearer test-key",
        }),
        body: JSON.stringify({ a: 1 }),
      }),
    );
    expect(trackPerfMock).toHaveBeenCalledTimes(1);
    expect(trackPerfMock).toHaveBeenCalledWith(
      "edge.call",
      expect.objectContaining({ attrs: { fn: "home-bootstrap", ok: true } }),
    );
  });

  it("maps structured and plain HTTP errors", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Nope" }, 400));
    const structured = await invokeEdge("feedback", {});
    expect(structured.error?.message).toBe("Nope");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonResponse("gateway", 404));
    const plain = await invokeEdge("feedback", {});
    expect(plain.error?.message).toBe("Request failed (404)");
  });

  it("rejects a non-JSON 2xx response instead of returning empty data", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse("<html>login</html>", 200));

    const result = await invokeEdge("feedback", {}, { retries: 0 });

    expect(result.data).toBeNull();
    expect(result.error?.message).toBe("Invalid JSON response from API");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(trackPerfMock).toHaveBeenCalledWith(
      "edge.call",
      expect.objectContaining({ attrs: { fn: "feedback", ok: false } }),
    );
  });

  it("retries transient 5xx and 429 failures with backoff, then succeeds", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "busy" }, 429))
      .mockResolvedValueOnce(jsonResponse({ error: "down" }, 503))
      .mockResolvedValueOnce(jsonResponse({ data: "ok" }));

    const result = await invokeEdge("feedback", {}, { retries: 2 });

    expect(result).toEqual({ data: { data: "ok" }, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(trackPerfMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry non-retryable 4xx responses", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "bad" }, 400));

    const result = await invokeEdge("feedback", {}, { retries: 3 });

    expect(result.error?.message).toBe("bad");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts a timed-out attempt with TimeoutError and retries it", async () => {
    fetchMock
      .mockImplementationOnce(abortableFetch())
      .mockResolvedValueOnce(jsonResponse({ data: "late" }));

    const result = await invokeEdge("feedback", {}, { timeoutMs: 10, retries: 1 });

    expect(result).toEqual({ data: { data: "late" }, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops with TimeoutError when every attempt times out", async () => {
    fetchMock.mockImplementation(abortableFetch());

    const result = await invokeEdge("feedback", {}, { timeoutMs: 10, retries: 0 });

    expect(result.data).toBeNull();
    expect(result.error?.name).toBe("TimeoutError");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns AbortError for a caller abort without retrying", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(abortableFetch());
    const pending = invokeEdge("feedback", {}, { signal: controller.signal, retries: 3 });
    controller.abort();

    const result = await pending;

    expect(result.data).toBeNull();
    expect(result.error?.name).toBe("AbortError");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns AbortError immediately when the caller signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await invokeEdge("feedback", {}, { signal: controller.signal });

    expect(result.error?.name).toBe("AbortError");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
