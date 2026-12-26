/**
 * Token memory cache (plan §6.3 / §11.1).
 *
 * Remembered sessions must read SecureStore exactly once per cold start;
 * every later token read (API headers, expiry checks, renewals) uses the
 * in-memory copy. clearTokens()/logout must invalidate the memory so a user
 * switch or teardown can never serve the previous session's token.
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
  setDeviceIdentifier: jest.fn(async () => {}),
  getDeviceFingerprint: jest.fn(async () => "fingerprint"),
  SecurityEventType: {
    LOGIN_SUCCESS: "LOGIN_SUCCESS",
    LOGIN_FAILURE: "LOGIN_FAILURE",
    TOKEN_REFRESH: "TOKEN_REFRESH",
    TOKEN_CLEAR: "TOKEN_CLEAR",
    APP_SCOPE_BLOCKED: "APP_SCOPE_BLOCKED",
    BIOMETRIC_ENABLED: "BIOMETRIC_ENABLED",
    BIOMETRIC_DISABLED: "BIOMETRIC_DISABLED",
  },
}));

jest.mock("@/services/sessionCredentials", () => ({
  saveCredentialEnvelope: jest.fn(async () => true),
  loadCredentialEnvelope: jest.fn(async () => ({ state: "missing" })),
  clearCredentialEnvelope: jest.fn(async () => true),
  saveLastEmail: jest.fn(async () => {}),
}));

import { getStoredItem } from "@/lib/secureStore";
import { clearTokens, loadTokens, saveTokens } from "@/services/auth";
import type { AuthTokens } from "@/types";

const getStoredMock = getStoredItem as jest.Mock;

const TOKEN_KEY = "padahub_tokens";

function makeTokens(expiresInSeconds: number, scope: "user" | "app" = "user"): AuthTokens {
  return {
    accessToken: `tok-${Math.random().toString(36).slice(2)}`,
    expiresAt: Date.now() / 1000 + expiresInSeconds,
    scope,
  };
}

describe("token memory cache", () => {
  beforeEach(async () => {
    mockSecureStore.clear();
    getStoredMock.mockClear();
    // Reset module-level memory between tests.
    await clearTokens();
  });

  it("reads SecureStore exactly once across repeated loads", async () => {
    const tokens = makeTokens(3600);
    mockSecureStore.set(TOKEN_KEY, JSON.stringify(tokens));

    await loadTokens();
    await loadTokens();
    await loadTokens();

    const tokenReads = getStoredMock.mock.calls.filter(([key]) => key === TOKEN_KEY);
    expect(tokenReads).toHaveLength(1);
  });

  it("saveTokens refreshes memory without another SecureStore read", async () => {
    mockSecureStore.set(TOKEN_KEY, JSON.stringify(makeTokens(3600)));
    await loadTokens();
    expect(getStoredMock.mock.calls.filter(([key]) => key === TOKEN_KEY)).toHaveLength(1);

    const rotated = makeTokens(1200);
    await saveTokens(rotated);
    const loaded = await loadTokens();
    expect(loaded?.accessToken).toBe(rotated.accessToken);
    expect(getStoredMock.mock.calls.filter(([key]) => key === TOKEN_KEY)).toHaveLength(1);
  });

  it("clearTokens invalidates the in-memory copy", async () => {
    mockSecureStore.set(TOKEN_KEY, JSON.stringify(makeTokens(3600)));
    await loadTokens();

    await clearTokens();

    expect(await loadTokens()).toBeNull();
  });

  it("a fresh sign-in after clear reads SecureStore once more, not per call", async () => {
    mockSecureStore.set(TOKEN_KEY, JSON.stringify(makeTokens(3600)));
    await loadTokens();
    await clearTokens();

    const secondSession = makeTokens(3600);
    mockSecureStore.set(TOKEN_KEY, JSON.stringify(secondSession));

    expect(await loadTokens()).toMatchObject({ accessToken: secondSession.accessToken });
    await loadTokens();
    await loadTokens();

    const tokenReads = getStoredMock.mock.calls.filter(([key]) => key === TOKEN_KEY);
    expect(tokenReads).toHaveLength(2);
  });

  it("corrupt stored JSON is dropped and memory stays clean", async () => {
    mockSecureStore.set(TOKEN_KEY, "not-json{");
    expect(await loadTokens()).toBeNull();
    expect(mockSecureStore.has(TOKEN_KEY)).toBe(false);

    // The poisoned value must not reach memory: the next save works normally.
    await saveTokens(makeTokens(600));
    expect((await loadTokens())?.accessToken).toBeDefined();
  });

  it("an app-scoped stored token is still surfaced by loadTokens (store decides)", async () => {
    // The auth store routes app-scoped tokens to signed-out; the memory cache
    // itself must not special-case scope, only expiry/format.
    const appTokens = makeTokens(3600, "app");
    mockSecureStore.set(TOKEN_KEY, JSON.stringify(appTokens));

    expect((await loadTokens())?.scope).toBe("app");
    await loadTokens();
    expect(getStoredMock.mock.calls.filter(([key]) => key === TOKEN_KEY)).toHaveLength(1);
  });
});
