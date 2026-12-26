/**
 * The TopScore OAuth client_id/client_secret must never leave the server.
 * These tests assert that the app talks to the `topscore-token` broker and
 * never sends credentials of its own.
 */

jest.mock("@/constants/config", () => ({
  APP_USER_AGENT: "Pada.org Mobile App/1.0",
  APP_NAME: "PADA Buddy",
  APP_VERSION: "1.0.0",
  PADA_ORG_URL: "https://pada.org",
  PADA_REGISTER_URL: "https://pada.org/e",
  SPORT_NAME: "Ultimate Frisbee",
  SPORT_EMOJI: "🥏",
  SESSION_DURATION_DAYS: 30,
  PAGE_SIZE: 20,
  CACHE_TTL: {},
  EXPO_PROJECT_ID: undefined,
  TOPSCORE_BASE_URL: "https://pada.usetopscore.com",
  API_URL: "https://pada-api.example.workers.dev",
  API_KEY: "test-api-key",
}));

const mockSecureStore = new Map<string, string>();

jest.mock("@/lib/secureStore", () => ({
  getStoredItem: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setStoredItem: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteStoredItem: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock("@/lib/securityAudit", () => ({
  logSecurityEvent: jest.fn(),
  setDeviceIdentifier: jest.fn(),
  getDeviceFingerprint: jest.fn(() => "device-fingerprint"),
  SecurityEventType: {
    LOGIN_SUCCESS: "LOGIN_SUCCESS",
    LOGIN_FAILURE: "LOGIN_FAILURE",
    TOKEN_REFRESH_SUCCESS: "TOKEN_REFRESH_SUCCESS",
    TOKEN_REFRESH_FAILURE: "TOKEN_REFRESH_FAILURE",
  },
}));

import { loginWithCredentials, clearTokens, getSessionScope, getValidAccessToken } from "@/services/auth";
import { getStoredItem, setStoredItem, deleteStoredItem } from "@/lib/secureStore";
import { clearLoginRateLimit } from "@/lib/validation";

global.fetch = jest.fn();
const fetchMock = global.fetch as jest.Mock;

function mockBrokerResponse(data: unknown, status = 200): void {
  fetchMock.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
    json: async () => data,
    headers: { get: () => null },
  });
}

const TOKEN_PAYLOAD = {
  access_token: "access-token",
  refresh_token: "refresh-token",
  expires_in: 3600,
};

beforeEach(async () => {
  fetchMock.mockReset();
  jest.clearAllMocks();
  mockSecureStore.clear();
  await clearTokens();
  clearLoginRateLimit("user@example.com");
});

describe("token broker client", () => {
  it("requests tokens from the server-side broker", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    const result = await loginWithCredentials("user@example.com", "secret", false);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://pada-api.example.workers.dev/v1/topscore-token"
    );
    expect(init.method).toBe("POST");
    expect(init.headers.apikey).toBe("test-api-key");
    expect(init.headers.Authorization).toBe("Bearer test-api-key");
  });

  it("never sends a client_id or client_secret from the app", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    await loginWithCredentials("user@example.com", "secret", false);

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.grant_type).toBe("password");
    expect(body.username).toBe("user@example.com");
    expect(body).not.toHaveProperty("client_id");
    expect(body).not.toHaveProperty("client_secret");
    expect(JSON.stringify(body)).not.toContain("client_secret");
  });

  it("keeps session-only sign-ins out of persistent storage", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    await loginWithCredentials("user@example.com", "secret", false);

    const tokenKeys = (setStoredItem as jest.Mock).mock.calls.filter(
      ([key]) => key === "padahub_tokens"
    );
    expect(tokenKeys).toHaveLength(0);
  });

  it("persists tokens for a remembered sign-in", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    await loginWithCredentials("user@example.com", "secret", true);

    const tokenKeys = (setStoredItem as jest.Mock).mock.calls.filter(
      ([key]) => key === "padahub_tokens"
    );
    expect(tokenKeys).toHaveLength(1);
  });

  it("returns a friendly error when the broker rejects the credentials", async () => {
    mockBrokerResponse({ error: "invalid_grant" }, 401);

    const result = await loginWithCredentials("user@example.com", "wrong", false);

    expect(result.success).toBe(false);
    expect(result.error).toBe("Invalid email or password.");
  });

  it("does not leak upstream error details to the user", async () => {
    mockBrokerResponse(
      { error: "server_error", error_description: "db password hunter2" },
      500
    );

    const result = await loginWithCredentials("user@example.com", "secret", false);

    expect(result.success).toBe(false);
    expect(result.error).not.toContain("hunter2");
    expect(result.error).toBe(
      "The sign-in service is unavailable right now. Please try again shortly."
    );
  });

  it("surfaces a network failure without exposing internals", async () => {
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));

    const result = await loginWithCredentials("user@example.com", "secret", false);

    expect(result.success).toBe(false);
    expect(result.error).toBe(
      "Unable to sign in. Please check your connection and try again."
    );
  });

  it("reads no credentials from storage when signing in", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    await loginWithCredentials("user@example.com", "secret", false);

    const readKeys = (getStoredItem as jest.Mock).mock.calls.map(([key]) => key);
    expect(readKeys).not.toContain("padahub_tokens");
  });

  it("never asks the broker for a client-credentials token", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    await loginWithCredentials("user@example.com", "secret", false);

    const bodies = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body as string));
    expect(bodies.every((body) => body.grant_type !== "client_credentials")).toBe(true);
  });

  it("stores the session with a user scope", async () => {
    mockBrokerResponse(TOKEN_PAYLOAD);

    await loginWithCredentials("user@example.com", "secret", true);

    const stored = (setStoredItem as jest.Mock).mock.calls.find(
      ([key]) => key === "padahub_tokens"
    );
    expect(stored).toBeDefined();
    const tokens = JSON.parse(stored[1] as string);
    expect(tokens.scope).toBe("user");
    await expect(getSessionScope()).resolves.toBe("user");
  });

  it("reports no scope when there is no session", async () => {
    await expect(getSessionScope()).resolves.toBeNull();
  });

  it("clears a session that cannot be refreshed instead of borrowing another identity", async () => {
    mockSecureStore.set(
      "padahub_tokens",
      JSON.stringify({
        accessToken: "fake-access-token",
        expiresAt: Date.now() - 60_000,
        scope: "user",
      }),
    );

    await expect(getValidAccessToken()).resolves.toBeNull();
    expect(deleteStoredItem).toHaveBeenCalledWith("padahub_tokens");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
