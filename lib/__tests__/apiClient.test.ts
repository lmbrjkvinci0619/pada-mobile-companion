/**
 * Tests for apiClient request behavior: auth header injection, envelope
 * unwrapping, and OAuth2 bearer flow (Basic Auth was removed — the client
 * secret no longer ships in the app).
 */

jest.mock("@/services/auth", () => ({
  getValidAccessToken: jest.fn(async () => "test-access-token"),
  getLastAuthFailure: jest.fn(() => "none"),
}));

import { apiClient, clearCache, setAuthExpiredHandler } from "../apiClient";
import { getValidAccessToken, getLastAuthFailure } from "@/services/auth";

global.fetch = jest.fn();
const fetchMock = global.fetch as jest.Mock;

function mockFetchResponse(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {}
) {
  fetchMock.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  });
}

beforeEach(() => {
  clearCache();
  fetchMock.mockReset();
  jest.clearAllMocks();
  setAuthExpiredHandler(null);
});

describe("apiClient", () => {
  it("attaches the OAuth2 bearer token to requests", async () => {
    mockFetchResponse({ status: 200, count: 0, result: [] });

    await apiClient.get("/api/teams");

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer test-access-token");
    expect(getValidAccessToken).toHaveBeenCalled();
  });

  it("unwraps the TopScore envelope for GET requests", async () => {
    mockFetchResponse({ status: 200, count: 1, result: [{ id: 42 }] });

    const result = await apiClient.get<Array<{ id: number }>>("/api/events");

    expect(result).toEqual([{ id: 42 }]);
  });

  it("never puts credentials in the query string", async () => {
    mockFetchResponse({ status: 200, count: 0, result: [] });

    await apiClient.get("/api/teams");

    const [url] = fetchMock.mock.calls[0];
    expect(String(url)).not.toContain("auth_token");
    expect(String(url)).not.toContain("api_csrf");
  });

  it("sends JSON bodies and parses the envelope on POST", async () => {
    mockFetchResponse({ status: 200, result: { ok: true } });

    await apiClient.post("/api/feedback", { subject: "hi" });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ subject: "hi" });
  });

  it("refreshes the token once and retries once after a 401", async () => {
    mockFetchResponse({ errors: [{ message: "expired" }] }, 401);
    mockFetchResponse({ status: 200, count: 0, result: [] });

    const result = await apiClient.get("/api/teams");

    expect(result).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getValidAccessToken).toHaveBeenCalledWith({ forceRefresh: true });
    expect(
      (getValidAccessToken as jest.Mock).mock.calls.filter(
        ([options]) => options?.forceRefresh === true,
      ),
    ).toHaveLength(1);
    // The retry uses the refreshed token without asking for another refresh.
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toMatch(/^Bearer /);
  });

  it("notifies the app when a 401 persists after refreshing the token", async () => {
    const onExpired = jest.fn();
    setAuthExpiredHandler(onExpired);
    (getValidAccessToken as jest.Mock)
      .mockResolvedValueOnce("stale-token")
      .mockResolvedValueOnce("fresh-token")
      .mockResolvedValue("fresh-token");
    mockFetchResponse({ errors: [{ message: "expired" }] }, 401);
    mockFetchResponse({ errors: [{ message: "still expired" }] }, 401);

    await expect(apiClient.get("/api/teams")).rejects.toThrow("Session expired");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("notifies the app when the session can no longer be renewed", async () => {
    const onExpired = jest.fn();
    setAuthExpiredHandler(onExpired);
    (getValidAccessToken as jest.Mock)
      .mockResolvedValueOnce("test-access-token")
      .mockResolvedValueOnce(null);
    (getLastAuthFailure as jest.Mock).mockReturnValueOnce("invalid");
    mockFetchResponse({ errors: [{ message: "expired" }] }, 401);

    await expect(apiClient.get("/api/teams")).rejects.toThrow("Session expired");
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("does not sign the user out when renewal fails transiently", async () => {
    const onExpired = jest.fn();
    setAuthExpiredHandler(onExpired);
    (getValidAccessToken as jest.Mock)
      .mockResolvedValueOnce("test-access-token")
      .mockResolvedValueOnce(null);
    (getLastAuthFailure as jest.Mock).mockReturnValueOnce("transient");
    mockFetchResponse({ errors: [{ message: "expired" }] }, 401);

    await expect(apiClient.get("/api/teams")).rejects.toThrow(
      "Your session needs to be refreshed",
    );
    expect(onExpired).not.toHaveBeenCalled();
  });

  it("keeps raw and unwrapped responses in separate cache entries", async () => {
    mockFetchResponse({ status: 200, count: 1, result: [{ id: 42 }] });

    const unwrapped = await apiClient.get<Array<{ id: number }>>("/api/persons/me");
    expect(unwrapped).toEqual([{ id: 42 }]);

    mockFetchResponse({ status: 200, count: 1, result: [{ id: 42 }] });

    const raw = await apiClient.getRaw<{ result: unknown }>("/api/persons/me");
    expect(raw).toEqual({ status: 200, count: 1, result: [{ id: 42 }] });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects with a NetworkError when the caller aborts", async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          const fail = () => {
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (init.signal?.aborted) {
            fail();
            return;
          }
          init.signal?.addEventListener("abort", fail);
        })
    );

    const controller = new AbortController();
    const pending = apiClient.get("/api/teams", { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toThrow("Request aborted");
  });

  it("emulates DELETE with the documented _method override", async () => {
    mockFetchResponse({ status: 200, result: { success: true } });

    await apiClient.delete("/api/teams/1/roster/2");

    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ _method: "DELETE" });
  });

  it("does not expose PUT/PATCH helpers", () => {
    const client = apiClient as unknown as Record<string, unknown>;
    expect(client.put).toBeUndefined();
    expect(client.patch).toBeUndefined();
  });
});
