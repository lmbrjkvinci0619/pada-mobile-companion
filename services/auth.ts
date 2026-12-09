import { getStoredItem, setStoredItem, deleteStoredItem } from "@/lib/secureStore";
import { SESSION_DURATION_DAYS, SUPABASE_URL, SUPABASE_ANON_KEY } from "@/constants/config";
import type { AuthTokens, User } from "@/types";
import { checkLoginRateLimit, recordFailedLogin, clearLoginRateLimit } from "@/lib/validation";
import { randomSessionId, SecureBuffer } from "@/lib/security";
import {
  logSecurityEvent,
  SecurityEventType,
  setDeviceIdentifier,
  getDeviceFingerprint,
} from "@/lib/securityAudit";

/**
 * TopScore OAuth2 Authentication
 *
 * The TopScore client_id/client_secret are NEVER embedded in the app bundle.
 * All token grants go through the `topscore-token` Supabase edge function,
 * which holds the credentials server-side and returns short-lived tokens.
 *
 * NOTES ON TOKEN REFRESH (per TopScore API spec v1.0):
 *   - 401/403 from the refresh endpoint: refresh token invalid → tokens cleared
 *   - unsupported_grant_type: server does not support refresh tokens
 *   - network/5xx: temporary failure → no logout, retried on next call
 */

const TOKEN_KEY = "padahub_tokens";
const USER_KEY = "padahub_user";
const SESSION_KEY = "padahub_session_id";
const DEVICE_FP_KEY = "padahub_device_fp";

let memoryTokens: AuthTokens | null = null;
let memoryOnlySession = false;
let refreshLock: Promise<string | null> | null = null;
let currentSessionId: string | null = null;
let refreshFailureCount = 0;
const MAX_REFRESH_FAILURES = 3;
const REFRESH_COOLDOWN_MS = 5000;
let lastRefreshFailure: number | null = null;
// Bumped on every clearTokens() so in-flight refreshes/initializations that
// started before logout can detect the session was torn down and must not
// persist new tokens.
let authGeneration = 0;

interface BrokerRequestBody {
  grant_type: "client_credentials" | "password" | "refresh_token";
  username?: string;
  password?: string;
  refresh_token?: string;
}

const BROKER_TIMEOUT_MS = 15000;

async function requestBrokerToken(
  body: BrokerRequestBody
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return {
      ok: false,
      status: 0,
      data: { error: "supabase_not_configured", error_description: "Supabase is not configured on this build." },
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BROKER_TIMEOUT_MS);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/topscore-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = {};
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      status: 0,
      data: { error: isAbort ? "timeout" : "network_error" },
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function saveTokens(tokens: AuthTokens): Promise<void> {
  await setStoredItem(TOKEN_KEY, JSON.stringify(tokens));
  const sessionId = await getOrCreateSessionId();
  await setStoredItem(`${TOKEN_KEY}_session`, sessionId);
}

export async function loadTokens(): Promise<AuthTokens | null> {
  if (memoryTokens) {
    return memoryTokens;
  }
  try {
    const raw = await getStoredItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as AuthTokens) : null;
  } catch {
    await deleteStoredItem(TOKEN_KEY);
    return null;
  }
}

export async function clearTokens(): Promise<void> {
  authGeneration++;
  memoryTokens = null;
  memoryOnlySession = false;
  refreshFailureCount = 0;
  lastRefreshFailure = null;
  if (refreshLock) {
    refreshLock = null;
  }
  await deleteStoredItem(TOKEN_KEY);
  await deleteStoredItem(`${TOKEN_KEY}_session`);
  await deleteStoredItem(USER_KEY);
  await deleteStoredItem(SESSION_KEY);
  await deleteStoredItem(DEVICE_FP_KEY);
  currentSessionId = null;
}

export async function saveDeviceFingerprint(): Promise<void> {
  const fp = getDeviceFingerprint();
  await setStoredItem(DEVICE_FP_KEY, fp);
}

export async function getStoredDeviceFingerprint(): Promise<string | null> {
  try {
    return await getStoredItem(DEVICE_FP_KEY);
  } catch {
    return null;
  }
}

export async function checkDeviceFingerprintChange(): Promise<boolean> {
  const stored = await getStoredDeviceFingerprint();
  if (!stored) return true;
  const current = getDeviceFingerprint();
  return stored !== current;
}

async function getOrCreateSessionId(): Promise<string> {
  if (currentSessionId) return currentSessionId;
  try {
    const stored = await getStoredItem(SESSION_KEY);
    if (stored) {
      currentSessionId = stored;
      return stored;
    }
  } catch {
  }
  currentSessionId = randomSessionId();
  await setStoredItem(SESSION_KEY, currentSessionId);
  return currentSessionId;
}


export async function saveUser(user: User): Promise<void> {
  await setStoredItem(USER_KEY, JSON.stringify(user));
}

export async function loadUser(): Promise<User | null> {
  try {
    const raw = await getStoredItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    await deleteStoredItem(USER_KEY);
    return null;
  }
}

export interface LoginResult {
  success: boolean;
  error?: string;
}

interface OAuthErrorResponse {
  error?: string;
  error_description?: string;
}

interface OAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
}

interface OAuthResponse {
  status: number;
  count: number;
  result: OAuthTokenResponse[];
  errors: unknown[];
}

function unwrapOAuthResponse(data: unknown): OAuthTokenResponse {
  if (!data || typeof data !== "object") {
    throw new Error("Invalid OAuth response");
  }
  const d = data as Record<string, unknown>;
  if ("result" in d && Array.isArray(d.result) && d.result.length > 0) {
    const first = d.result[0];
    if (typeof first === "object" && first !== null) {
      return first as OAuthTokenResponse;
    }
  }
  if ("access_token" in d) {
    return d as unknown as OAuthTokenResponse;
  }
  throw new Error("Invalid OAuth response: missing result or access_token");
}

export async function loginWithCredentials(
  email: string,
  password: string,
  rememberMe: boolean = true
): Promise<LoginResult> {
  const identifier = email.trim().toLowerCase();
  const rateLimit = checkLoginRateLimit(identifier);

  if (!rateLimit.allowed) {
    const minutes = Math.ceil((rateLimit.retryAfterMs ?? 0) / 60000);
    return {
      success: false,
      error: `Too many login attempts. Please try again in ${minutes} minute(s).`,
    };
  }

  const passwordBuffer = new SecureBuffer();

  try {
    passwordBuffer.set(password);
    const passwordPlain = passwordBuffer.getAndClear();

    const res = await requestBrokerToken({
      grant_type: "password",
      username: identifier,
      password: passwordPlain,
    });

    if (!res.ok) {
      const status = res.status;
      if (__DEV__) console.warn("[auth] password grant rejected:", status, String(res.data?.error ?? "").slice(0, 100));

      if (status === 429) {
        return {
          success: false,
          error: "Too many sign-in attempts. Please wait a moment and try again.",
        };
      }

      if (status === 0) {
        return {
          success: false,
          error: "Unable to sign in. Please check your connection and try again.",
        };
      }

      if (status >= 500) {
        return {
          success: false,
          error: "The sign-in service is unavailable right now. Please try again shortly.",
        };
      }

      recordFailedLogin(identifier);
      logSecurityEvent(SecurityEventType.LOGIN_FAILURE, {
        userId: identifier,
        metadata: { reason: status === 401 || status === 400 ? "invalid_credentials" : `http_${status}` },
      });
      return {
        success: false,
        error: "Invalid email or password.",
      };
    }

    clearLoginRateLimit(identifier);

    const fpChanged = await checkDeviceFingerprintChange();
    setDeviceIdentifier(getDeviceFingerprint());
    if (fpChanged) {
      logSecurityEvent(SecurityEventType.LOGIN_SUCCESS, {
        userId: identifier,
        metadata: { rememberMe, deviceFingerprintChanged: true },
      });
    } else {
      logSecurityEvent(SecurityEventType.LOGIN_SUCCESS, {
        userId: identifier,
        metadata: { rememberMe },
      });
    }

    const tokenData = unwrapOAuthResponse(res.data as unknown as OAuthResponse);
    const expiry =
      Date.now() + (tokenData.expires_in ?? SESSION_DURATION_DAYS * 86400) * 1000;

    const tokens: AuthTokens = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: expiry,
    };

    await saveDeviceFingerprint();

    if (rememberMe) {
      await saveTokens(tokens);
    } else {
      memoryTokens = tokens;
      memoryOnlySession = true;
    }

    return { success: true };
  } catch (error) {
    if (__DEV__) console.error("[auth] loginWithCredentials error:", error instanceof Error ? error.message : String(error));
    return { success: false, error: "Unable to sign in. Please check your connection and try again." };
  } finally {
    passwordBuffer.clear();
  }
}

export function isTokenExpired(tokens: AuthTokens): boolean {
  const EXPIRY_BUFFER_MS = 5 * 60 * 1000;
  return Date.now() >= tokens.expiresAt - EXPIRY_BUFFER_MS;
}

export async function loginWithClientCredentials(
  rememberMe: boolean = true
): Promise<LoginResult> {
  try {
    const res = await requestBrokerToken({ grant_type: "client_credentials" });

    if (!res.ok) {
      const errorMsg =
        (res.data?.error_description as string) ||
        (res.data?.error as string) ||
        (res.status === 0 ? "Network error" : `HTTP ${res.status}`);
      if (__DEV__) console.error("Client credentials grant failed:", errorMsg);
      return { success: false, error: "Authentication failed. Please try again shortly." };
    }

    const tokenData = unwrapOAuthResponse(res.data as unknown as OAuthResponse);
    const expiry = Date.now() + (tokenData.expires_in ?? 3600) * 1000;
    const tokens: AuthTokens = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token ?? "",
      expiresAt: expiry,
    };

    if (rememberMe) {
      await saveTokens(tokens);
    } else {
      memoryTokens = tokens;
      memoryOnlySession = true;
    }

    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Network error" };
  }
}

export async function getValidAccessToken(options?: { forceRefresh?: boolean }): Promise<string | null> {
  const tokens = await loadTokens();
  if (!tokens) return null;
  if (!options?.forceRefresh && !isTokenExpired(tokens)) return tokens.accessToken;

  if (lastRefreshFailure !== null && Date.now() - lastRefreshFailure < REFRESH_COOLDOWN_MS) {
    return null;
  }

  if (!tokens.refreshToken) {
    if (refreshFailureCount >= MAX_REFRESH_FAILURES) {
      if (__DEV__) console.warn("No refresh token and max re-auth failures reached - clearing credentials");
      await clearTokens();
      return null;
    }
    refreshFailureCount++;
    lastRefreshFailure = Date.now();
    const result = await loginWithClientCredentials(!memoryOnlySession);
    if (result.success) {
      refreshFailureCount = 0;
      lastRefreshFailure = null;
      const newTokens = await loadTokens();
      return memoryOnlySession ? memoryTokens?.accessToken ?? null : newTokens?.accessToken ?? null;
    }
    return null;
  }

  if (refreshLock) {
    return refreshLock;
  }

  const generationAtStart = authGeneration;

  refreshLock = (async () => {
    try {
      const currentTokens = await loadTokens();
      if (!currentTokens || !currentTokens.refreshToken) {
        return null;
      }

      const res = await requestBrokerToken({
        grant_type: "refresh_token",
        refresh_token: currentTokens.refreshToken,
      });

      // Bail out if the session was torn down while the request was in flight.
      if (generationAtStart !== authGeneration) {
        return null;
      }

      if (res.ok) {
        refreshFailureCount = 0;
        lastRefreshFailure = null;
        logSecurityEvent(SecurityEventType.TOKEN_REFRESH_SUCCESS);
        const tokenData = unwrapOAuthResponse(res.data as unknown as OAuthResponse);
        const expiry = Date.now() + (tokenData.expires_in ?? 3600) * 1000;
        const newTokens: AuthTokens = {
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token ?? currentTokens.refreshToken,
          expiresAt: expiry,
        };
        if (memoryOnlySession) {
          memoryTokens = newTokens;
        } else {
          await saveTokens(newTokens);
        }
        return tokenData.access_token;
      }

      if (res.status === 401 || res.status === 403) {
        logSecurityEvent(SecurityEventType.TOKEN_REFRESH_FAILURE, {
          metadata: { reason: "refresh_token_invalid" },
        });
        if (__DEV__) console.warn("Refresh token rejected (401/403) - clearing credentials. User must re-authenticate.");
        await clearTokens();
        return null;
      }

      const error = res.data.error as string | undefined;
      const errorMsg = (res.data.error_description as string) || error || `HTTP ${res.status}`;

      if (error === "unsupported_grant_type") {
        logSecurityEvent(SecurityEventType.TOKEN_REFRESH_FAILURE, {
          metadata: { reason: "unsupported_grant_type" },
        });
        if (__DEV__) console.warn(`Refresh token grant not supported by server (${errorMsg}). Please sign in again.`);
        await clearTokens();
        return null;
      }

      logSecurityEvent(SecurityEventType.TOKEN_REFRESH_FAILURE, {
        metadata: { status: res.status, reason: errorMsg },
      });
      if (__DEV__) console.warn(`Token refresh failed (${res.status}): ${errorMsg}. Will retry on next call.`);
      lastRefreshFailure = Date.now();
      return null;
    } catch (error) {
      logSecurityEvent(SecurityEventType.TOKEN_REFRESH_FAILURE, {
        metadata: { reason: error instanceof Error ? error.message : "unknown" },
      });
      if (__DEV__) console.warn("Token refresh error (network/server issue). Will retry on next call:", error instanceof Error ? error.message : "Unknown error");
      lastRefreshFailure = Date.now();
      return null;
    }
  })();

  const result = await refreshLock;
  refreshLock = null;
  return result;
}