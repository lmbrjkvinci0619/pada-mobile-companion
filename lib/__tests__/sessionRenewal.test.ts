/**
 * Strategy A session renewal: TopScore issues no refresh token, so an expired
 * access token is renewed by replaying the password grant with the
 * biometric-gated credential envelope. These tests pin the failure
 * classification — a network blip must not sign the user out, while rejected
 * credentials must.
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

let mockEnvelope: { email: string; password: string } | null = null;
const mockClearCredentialEnvelope = jest.fn(async () => {
  mockEnvelope = null;
});

jest.mock("@/services/sessionCredentials", () => ({
  saveCredentialEnvelope: jest.fn(async () => true),
  loadCredentialEnvelope: jest.fn(async () =>
    mockEnvelope
      ? { state: "ok", credentials: mockEnvelope }
      : { state: "missing" },
  ),
  clearCredentialEnvelope: () => mockClearCredentialEnvelope(),
  saveLastEmail: jest.fn(async () => {}),
}));

jest.mock("@/lib/securityAudit", () => ({
  logSecurityEvent: jest.fn(),
  setDeviceIdentifier: jest.fn(async () => {}),
  getDeviceFingerprint: jest.fn(async () => "fingerprint"),
  SecurityEventType: {
    LOGIN_SUCCESS: "LOGIN_SUCCESS",
    LOGIN_FAILURE: "LOGIN_FAILURE",
    TOKEN_REFRESH_SUCCESS: "TOKEN_REFRESH_SUCCESS",
    TOKEN_REFRESH_FAILURE: "TOKEN_REFRESH_FAILURE",
  },
}));

import {
  clearTokens,
  getValidAccessToken,
  getLastAuthFailure,
  loadTokens,
  saveTokens,
} from "@/services/auth";
import { deleteStoredItem, getStoredItem } from "@/lib/secureStore";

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

function storeExpiredToken(): void {
  mockSecureStore.set(
    "padahub_tokens",
    JSON.stringify({
      accessToken: "expired-access-token",
      expiresAt: Date.now() - 60_000,
      scope: "user",
    }),
  );
}

beforeEach(async () => {
  fetchMock.mockReset();
  mockSecureStore.clear();
  mockEnvelope = null;
  await clearTokens();
  jest.clearAllMocks();
});

describe("access token renewal", () => {
  it("returns a live token without contacting the broker", async () => {
    mockSecureStore.set(
      "padahub_tokens",
      JSON.stringify({
        accessToken: "live-token",
        expiresAt: Date.now() + 60 * 60 * 1000,
        scope: "user",
      }),
    );

    await expect(getValidAccessToken()).resolves.toBe("live-token");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renews an expired token by replaying the password grant", async () => {
    storeExpiredToken();
    mockEnvelope = { email: "player@pada.org", password: "secret" };
    mockBrokerResponse({ access_token: "renewed-token", expires_in: 3600 });

    await expect(getValidAccessToken()).resolves.toBe("renewed-token");
    expect(getLastAuthFailure()).toBe("none");

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toEqual({
      grant_type: "password",
      username: "player@pada.org",
      password: "secret",
    });

    const stored = JSON.parse(mockSecureStore.get("padahub_tokens") as string);
    expect(stored.accessToken).toBe("renewed-token");
  });

  it("keeps the session when renewal fails for a transient reason", async () => {
    storeExpiredToken();
    mockEnvelope = { email: "player@pada.org", password: "secret" };
    mockBrokerResponse({ error: "server_error" }, 503);

    await expect(getValidAccessToken()).resolves.toBeNull();
    expect(getLastAuthFailure()).toBe("transient");
    expect(deleteStoredItem).not.toHaveBeenCalledWith("padahub_tokens");
    expect(mockEnvelope).not.toBeNull();
  });

  it("ends the session when the stored credentials are rejected", async () => {
    storeExpiredToken();
    mockEnvelope = { email: "player@pada.org", password: "old" };
    mockBrokerResponse({ error: "invalid_grant" }, 401);

    await expect(getValidAccessToken()).resolves.toBeNull();
    expect(getLastAuthFailure()).toBe("invalid");
    expect(deleteStoredItem).toHaveBeenCalledWith("padahub_tokens");
    expect(mockClearCredentialEnvelope).toHaveBeenCalled();
    expect(mockEnvelope).toBeNull();
  });

  it("keeps the session when the biometric prompt is cancelled", async () => {
    storeExpiredToken();
    const { loadCredentialEnvelope } = jest.requireMock("@/services/sessionCredentials") as {
      loadCredentialEnvelope: jest.Mock;
    };
    loadCredentialEnvelope.mockResolvedValueOnce({ state: "denied" });

    await expect(getValidAccessToken()).resolves.toBeNull();
    expect(getLastAuthFailure()).toBe("transient");
    expect(deleteStoredItem).not.toHaveBeenCalledWith("padahub_tokens");
  });

  it("ends the session when no renewal envelope exists", async () => {
    storeExpiredToken();
    mockEnvelope = null;

    await expect(getValidAccessToken()).resolves.toBeNull();
    expect(getLastAuthFailure()).toBe("invalid");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deleteStoredItem).toHaveBeenCalledWith("padahub_tokens");
  });
});

describe("token memory cache", () => {
  const tokenReads = () =>
    (getStoredItem as jest.Mock).mock.calls.filter(([key]) => key === "padahub_tokens").length;

  function storeLiveToken(accessToken: string): void {
    mockSecureStore.set(
      "padahub_tokens",
      JSON.stringify({ accessToken, expiresAt: Date.now() + 60 * 60 * 1000, scope: "user" }),
    );
  }

  it("reads SecureStore at most once per session", async () => {
    storeLiveToken("live-token");
    (getStoredItem as jest.Mock).mockClear();

    await loadTokens();
    await loadTokens();
    await expect(getValidAccessToken()).resolves.toBe("live-token");

    expect(tokenReads()).toBe(1);
  });

  it("saveTokens keeps the memory copy coherent without a SecureStore token read", async () => {
    await saveTokens({ accessToken: "fresh", expiresAt: Date.now() + 60_000, scope: "user" });
    (getStoredItem as jest.Mock).mockClear();

    await expect(loadTokens()).resolves.toMatchObject({ accessToken: "fresh" });
    expect(tokenReads()).toBe(0);
  });

  it("clearTokens (logout / user switch) invalidates the memory copy", async () => {
    storeLiveToken("user-a");
    await expect(loadTokens()).resolves.toMatchObject({ accessToken: "user-a" });
    expect(tokenReads()).toBe(1);

    await clearTokens();
    storeLiveToken("user-b");

    await expect(loadTokens()).resolves.toMatchObject({ accessToken: "user-b" });
    expect(tokenReads()).toBe(2);
  });
});
