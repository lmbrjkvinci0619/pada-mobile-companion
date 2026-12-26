import { getStoredItem, setStoredItem, deleteStoredItem } from "@/lib/secureStore";
import { SESSION_DURATION_DAYS, API_URL, API_KEY } from "@/constants/config";
import type { AuthTokens, User } from "@/types";
import { checkLoginRateLimit, recordFailedLogin, clearLoginRateLimit } from "@/lib/validation";
import { randomSessionId, SecureBuffer } from "@/lib/security";
import {
  logSecurityEvent,
  SecurityEventType,
  setDeviceIdentifier,
  getDeviceFingerprint,
} from "@/lib/securityAudit";
import {
  saveCredentialEnvelope,
  loadCredentialEnvelope,
  clearCredentialEnvelope,
  saveLastEmail,
} from "@/services/sessionCredentials";

/**
 * TopScore OAuth2 Authentication
 *
 * The TopScore client_id/client_secret are NEVER embedded in the app bundle.
 * All token grants go through the `topscore-token` Worker route, which holds
 * the credentials server-side and returns short-lived tokens.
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
const REFRESH_COOLDOWN_MS = 5000;
let lastRefreshFailure: number | null = null;
// Bumped on every clearTokens() so in-flight refreshes/initializations that
// started before logout can detect the session was torn down and must not
// persist new tokens.
let authGeneration = 0;

/**
 * Why the last renewal attempt failed:
 *   - "transient": network/server problem — keep the session and retry later.
 *   - "invalid":   credentials/grants rejected — the user must sign in again.
 */
export type AuthFailureReason = "none" | "transient" | "invalid";
let lastAuthFailure: AuthFailureReason = "none";

export function getLastAuthFailure(): AuthFailureReason {
  return lastAuthFailure;
}

interface BrokerRequestBody {
  grant_type: "password" | "refresh_token";
  username?: string;
  password?: string;
  refresh_token?: string;
}

const BROKER_TIMEOUT_MS = 15000;

async function requestBrokerToken(
  body: BrokerRequestBody
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  if (!API_URL || !API_KEY) {
    return {
      ok: false,
      status: 0,
      data: { error: "api_not_configured", error_description: "The API is not configured on this build." },
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BROKER_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL.replace(/\/+$/, "")}/v1/topscore-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: API_KEY,
        Authorization: `Bearer ${API_KEY}`,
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
  // Keep the in-memory copy coherent with what was persisted so API calls
  // never go back to SecureStore for tokens.
  memoryTokens = tokens;
  const sessionId = await getOrCreateSessionId();
  await setStoredItem(`${TOKEN_KEY}_session`, sessionId);
}

export async function loadTokens(): Promise<AuthTokens | null> {
  if (memoryTokens) {
    return memoryTokens;
  }
  try {
    const raw = await getStoredItem(TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthTokens;
    if (parsed && typeof parsed.accessToken === "string" && typeof parsed.expiresAt === "number") {
      // One SecureStore read per session: subsequent calls (apiClient headers,
      // expiry checks, renewals) read the in-memory copy.
      memoryTokens = parsed;
      return parsed;
    }
    return null;
  } catch {
    await deleteStoredItem(TOKEN_KEY);
    return null;
  }
}

/**
 * The scope of the stored session. Legacy tokens (stored before scopes were
 * introduced) have no `scope`; they are treated as user sessions because the
 * server is the authority that rejects app-scoped tokens.
 */
export async function getSessionScope(): Promise<"app" | "user" | null> {
  const tokens = await loadTokens();
  if (!tokens) return null;
  return tokens.scope === "app" ? "app" : "user";
}

/** True when the current token was minted with the client-credentials grant. */
export async function isAppScopedSession(): Promise<boolean> {
  return (await getSessionScope()) === "app";
}

export async function clearTokens(): Promise<void> {
  authGeneration++;
  memoryTokens = null;
  memoryOnlySession = false;
  lastRefreshFailure = null;
  lastAuthFailure = "none";
  if (refreshLock) {
    refreshLock = null;
  }
  await deleteStoredItem(TOKEN_KEY);
  await deleteStoredItem(`${TOKEN_KEY}_session`);
  await deleteStoredItem(USER_KEY);
  await deleteStoredItem(SESSION_KEY);
  await deleteStoredItem(DEVICE_FP_KEY);
  await clearCredentialEnvelope();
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

      lastAuthFailure =
        status === 0 || status === 429 || status >= 500 ? "transient" : "invalid";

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
      scope: "user",
    };

    await saveDeviceFingerprint();
    lastAuthFailure = "none";
    await saveLastEmail(identifier);

    if (rememberMe) {
      await saveTokens(tokens);
      // Strategy A: keep a biometric-gated credential envelope so the session
      // can be silently renewed when the 1h access token expires.
      await saveCredentialEnvelope(identifier, passwordPlain);
    } else {
      memoryTokens = tokens;
      memoryOnlySession = true;
      await clearCredentialEnvelope();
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

/**
 * Strategy A renewal: replay the password grant with the biometric-gated
 * credential envelope. Returns the new access token, or null when renewal is
 * unavailable. Classifies the failure so callers can tell a transient network
 * problem from credentials that are genuinely rejected.
 */
async function silentReauthenticate(): Promise<string | null> {
  const stored = await loadCredentialEnvelope();
  if (stored.state === "denied") {
    // The user cancelled the biometric prompt or the OS refused the read.
    // Keep the session so they can try again instead of forcing a re-login.
    lastAuthFailure = "transient";
    return null;
  }
  if (stored.state === "missing") {
    lastAuthFailure = "invalid";
    return null;
  }
  const envelope = stored.credentials;

  const res = await requestBrokerToken({
    grant_type: "password",
    username: envelope.email,
    password: envelope.password,
  });

  if (!res.ok) {
    if (res.status === 0 || res.status === 429 || res.status >= 500) {
      lastAuthFailure = "transient";
      if (__DEV__) console.warn("[auth] silent renewal temporarily failed:", res.status);
      return null;
    }
    // 400/401/403: the stored credentials are no longer valid. Drop the
    // envelope so we do not keep prompting for biometrics on every request.
    lastAuthFailure = "invalid";
    await clearCredentialEnvelope();
    if (__DEV__) console.warn("[auth] silent renewal rejected stored credentials:", res.status);
    return null;
  }

  try {
    const tokenData = unwrapOAuthResponse(res.data as unknown as OAuthResponse);
    const expiry = Date.now() + (tokenData.expires_in ?? 3600) * 1000;
    const newTokens: AuthTokens = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: expiry,
      scope: "user",
    };
    await saveTokens(newTokens);
    await saveLastEmail(envelope.email);
    lastAuthFailure = "none";
    logSecurityEvent(SecurityEventType.LOGIN_SUCCESS, {
      userId: envelope.email,
      metadata: { silentRenewal: true },
    });
    return tokenData.access_token;
  } catch {
    lastAuthFailure = "invalid";
    return null;
  }
}

export async function getValidAccessToken(options?: { forceRefresh?: boolean }): Promise<string | null> {
  const tokens = await loadTokens();
  if (!tokens) return null;
  if (!options?.forceRefresh && !isTokenExpired(tokens)) {
    lastAuthFailure = "none";
    return tokens.accessToken;
  }

  if (lastRefreshFailure !== null && Date.now() - lastRefreshFailure < REFRESH_COOLDOWN_MS) {
    return null;
  }

  if (refreshLock) {
    return refreshLock;
  }

  const generationAtStart = authGeneration;


  refreshLock = (async () => {
    try {
      const currentTokens = await loadTokens();
      if (!currentTokens) return null;

      // 1. Legacy refresh-token grant. Kept for any token set that carries a
      // refresh token; TopScore currently issues none.
      if (currentTokens.refreshToken) {
        const refreshRes = await requestBrokerToken({
          grant_type: "refresh_token",
          refresh_token: currentTokens.refreshToken,
        });

        if (generationAtStart !== authGeneration) return null;

        if (refreshRes.ok) {
          lastRefreshFailure = null;
          lastAuthFailure = "none";
          logSecurityEvent(SecurityEventType.TOKEN_REFRESH_SUCCESS);
          const tokenData = unwrapOAuthResponse(refreshRes.data as unknown as OAuthResponse);
          const expiry = Date.now() + (tokenData.expires_in ?? 3600) * 1000;
          const newTokens: AuthTokens = {
            accessToken: tokenData.access_token,
            refreshToken: tokenData.refresh_token ?? currentTokens.refreshToken,
            expiresAt: expiry,
            scope: currentTokens.scope ?? "user",
          };
          if (memoryOnlySession) {
            memoryTokens = newTokens;
          } else {
            await saveTokens(newTokens);
          }
          return tokenData.access_token;
        }

        const error = refreshRes.data.error as string | undefined;
        if (refreshRes.status === 0 || refreshRes.status === 429 || refreshRes.status >= 500) {
          // Transient: keep the session and retry on the next call.
          lastAuthFailure = "transient";
          lastRefreshFailure = Date.now();
          return null;
        }

        logSecurityEvent(SecurityEventType.TOKEN_REFRESH_FAILURE, {
          metadata: {
            status: refreshRes.status,
            reason: error ?? "refresh_failed",
          },
        });
        // Terminal refresh failure: fall through to Strategy A renewal.
      }

      if (generationAtStart !== authGeneration) return null;

      // 2. Strategy A: replay the password grant with the biometric-gated
      // credential envelope.
      if (__DEV__) console.warn("[auth] Access token expired; attempting silent renewal");
      const renewed = await silentReauthenticate();

      if (generationAtStart !== authGeneration) return null;

      if (renewed) {
        lastRefreshFailure = null;
        return renewed;
      }

      if (lastAuthFailure === "transient") {
        lastRefreshFailure = Date.now();
        return null;
      }

      // No envelope or rejected credentials: end the session.
      if (__DEV__) console.warn("Session cannot be renewed - clearing credentials");
      await clearTokens();
      // clearTokens() resets the reason; keep it "invalid" so callers know this
      // was a rejected session rather than a transient outage.
      lastAuthFailure = "invalid";
      return null;
    } catch (error) {
      logSecurityEvent(SecurityEventType.TOKEN_REFRESH_FAILURE, {
        metadata: { reason: error instanceof Error ? error.message : "unknown" },
      });
      if (__DEV__) console.warn("Token renewal error (network/server issue). Will retry on next call:", error instanceof Error ? error.message : "Unknown error");
      lastAuthFailure = "transient";
      lastRefreshFailure = Date.now();
      return null;
    }
  })();

  const result = await refreshLock;
  refreshLock = null;
  return result;
}

/**
 * Renew the session if the access token is close to expiring. Returns true when
 * a usable access token exists afterwards.
 */
export async function ensureFreshSession(): Promise<boolean> {
  const token = await getValidAccessToken();
  return token !== null;
}