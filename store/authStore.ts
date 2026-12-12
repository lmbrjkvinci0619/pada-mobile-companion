import { create } from "zustand";
import type { User } from "@/types";
import {
  saveTokens,
  loadTokens,
  clearTokens,
  saveUser,
  loadUser,
  loginWithCredentials,
  ensureFreshSession,
  getLastAuthFailure,
} from "@/services/auth";
import { fetchCurrentUser } from "@/services/topscore";
import { fetchUserCapabilities, applyCapabilitiesToUser, fetchResolvedTeamRoles, syncMyRoles } from "@/services/capabilities";
import { queryClient } from "@/lib/queryClient";
import { clearPersistedQueries } from "@/lib/queryPersister";
import { clearCache as clearApiCache, setCacheUserContext } from "@/lib/apiClient";
import { ApiError, isAuthError } from "@/lib/errors";
import { clearLoginRateLimit } from "@/lib/validation";
import { unregisterAllPushTokensForUser } from "@/services/announcements";
import { useSettingsStore } from "@/store/settingsStore";
import { clearCredentialEnvelope } from "@/services/sessionCredentials";
import { logObserveEvent, reportObserveError } from "@/lib/observability";
import {
  isBiometricEnabled,
  setBiometricEnabled as setBiometricEnabledSetting,
  authenticateWithBiometrics,
  getBiometricStatus,
} from "@/lib/biometricAuth";


interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  biometricAvailable: boolean;
  biometricEnabled: boolean;
  /** Set when credentials were accepted but the profile could not be loaded. */
  pendingProfileEmail: string | null;

  initialize: () => Promise<void>;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<boolean>;
  logout: () => Promise<void>;
  /** Tear down the local session after a terminal 401. */
  handleAuthExpired: () => Promise<void>;
  /** Retry loading the profile with the token already on the device. */
  retryPendingProfile: () => Promise<boolean>;
  setError: (msg: string | null) => void;
  refreshUser: () => Promise<void>;
  enableBiometric: (enable: boolean) => Promise<boolean>;
  authenticateWithBiometric: () => Promise<boolean>;
  checkBiometricAvailability: () => Promise<void>;
}

let initializeRunId = 0;
let teardownInFlight: Promise<void> | null = null;

function isSessionRejected(error: unknown): boolean {
  return isAuthError(error) || (error instanceof ApiError && error.status === 401);
}

/**
 * Clear every piece of local state tied to the signed-in user. Used by logout
 * and by the terminal-401 path so a signed-out device can never render another
 * user's cached data.
 */
async function teardownSession(): Promise<void> {
  await clearTokens();
  await clearCredentialEnvelope();
  await queryClient.clear();
  await clearPersistedQueries();
  clearApiCache();
  setCacheUserContext(null);
  useSettingsStore.getState().resetSettings();
}

/**
 * Refresh server-derived capabilities (org admin, coordinator) and merge them
 * onto the cached profile. The TopScore profile payload itself carries no
 * permission names, so these flags can only come from the capability endpoint.
 */
async function refreshCapabilities(user: User): Promise<void> {
  try {
    // Self-seed this caller's team/coordinator rows from their own TopScore
    // token before reading capabilities, so a fresh login reflects current
    // roles. Best effort; failures leave the existing mirror in place.
    await syncMyRoles();
    const capabilities = await fetchUserCapabilities();
    if (!capabilities) return;
    const updated: User = {
      ...user,
      isAdmin: capabilities.isOrgAdmin || user.isAdmin,
      isCoordinator: capabilities.isCoordinator || user.isCoordinator,
    };
    await saveUser(updated);
    useAuthStore.setState((state) =>
      state.user?.id === updated.id ? { user: updated } : {},
    );
    if (capabilities.isOrgAdmin || capabilities.isCoordinator) {
      // Staff additionally refresh the whole team-role mirror (all teams, not
      // just their own) so captains who have not opened the app yet are seeded.
      void fetchResolvedTeamRoles();
    }
  } catch {
    // Capability refresh is best-effort; the server remains authoritative.
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,
  error: null,
  biometricAvailable: false,
  biometricEnabled: false,
  pendingProfileEmail: null,

  initialize: async () => {
    // Single-flight: a second call while one is in flight joins the same work.
    const runId = ++initializeRunId;
    const isStale = () => runId !== initializeRunId;
    set({ isLoading: true });

    const initPromise = (async () => {
      try {
        const [tokens, cachedUser] = await Promise.all([
          loadTokens(),
          loadUser(),
        ]);

        const [biometricAvailable, biometricEnabled] = await Promise.all([
          getBiometricStatus().then((s) => s.available).catch(() => false),
          isBiometricEnabled().catch(() => false),
        ]);

        if (isStale()) return;

        if (!tokens) {
          set({
            isAuthenticated: false,
            isLoading: false,
            biometricAvailable,
            biometricEnabled,
            pendingProfileEmail: null,
          });
          return;
        }

        if (tokens.scope === "app") {
          // A client-credentials token identifies the OAuth key owner, not
          // this device's user. Wipe it so no API call keeps running as the
          // key owner, then leave the device signed out.
          await clearTokens();
          set({
            user: null,
            isAuthenticated: false,
            isLoading: false,
            biometricAvailable,
            biometricEnabled,
          });
          return;
        }

        // Validate (and, when expired, renew) before trusting the cached
        // profile. Without this a dead token would render the app as signed in
        // while every request returns empty data.
        const usable = await ensureFreshSession();
        if (isStale()) return;
        if (!usable) {
          // A transient failure (offline, broker down) is not proof the session
          // is dead: keep the remembered user on the cached/offline view and
          // let the next successful request renew normally.
          const transient = getLastAuthFailure() === "transient";
          const hasCachedUser = Boolean(cachedUser && cachedUser.id && cachedUser.id !== "undefined");
          if (transient && hasCachedUser && cachedUser) {
            setCacheUserContext(cachedUser.id);
            set({
              user: cachedUser,
              isAuthenticated: true,
              isLoading: false,
              biometricAvailable,
              biometricEnabled,
              pendingProfileEmail: null,
            });
            return;
          }
          set({
            user: null,
            isAuthenticated: false,
            isLoading: false,
            biometricAvailable,
            biometricEnabled,
          });
          return;
        }

        if (cachedUser && cachedUser.id && cachedUser.id !== "undefined") {
          const previousContext = useAuthStore.getState().user?.id ?? null;
          if (previousContext && previousContext !== cachedUser.id) {
            queryClient.clear();
            clearApiCache();
          }
          setCacheUserContext(cachedUser.id);
          set({
            user: cachedUser,
            isAuthenticated: true,
            isLoading: false,
            biometricAvailable,
            biometricEnabled,
            pendingProfileEmail: null,
          });
          void refreshCapabilities(cachedUser);
          return;
        }

        try {
          const freshUser = await fetchCurrentUser();
          if (isStale()) return;
          const userWithCapabilities = await applyCapabilitiesToUser(freshUser);
          await saveUser(userWithCapabilities);
          setCacheUserContext(userWithCapabilities.id);
          set({
            user: userWithCapabilities,
            isAuthenticated: true,
            isLoading: false,
            biometricAvailable,
            biometricEnabled,
            pendingProfileEmail: null,
          });
        } catch (e) {
          if (isStale()) return;
          if (__DEV__) console.error("[Startup] authStore: fetchCurrentUser failed:", e instanceof Error ? e.message : String(e));
          if (isSessionRejected(e)) {
            await clearTokens();
          }
          set({
            isAuthenticated: false,
            isLoading: false,
            biometricAvailable,
            biometricEnabled,
          });
        }
      } catch (e) {
        if (isStale()) return;
        if (__DEV__) console.error("[Startup] authStore: initialize() error:", e instanceof Error ? e.message : String(e));
        set({ isAuthenticated: false, isLoading: false });
      }
    })();

    const timeout = new Promise<"timed-out">((resolve) =>
      setTimeout(() => resolve("timed-out"), 10000)
    );

    const outcome = await Promise.race([initPromise.then(() => "done" as const), timeout]);
    if (outcome === "timed-out" && !isStale()) {
      // Fail open to a signed-out state so the UI never hangs on the splash
      // screen; the background init may still complete and flip state later.
      set({ isLoading: false });
    }
  },

  login: async (email: string, password: string, rememberMe: boolean = true) => {
    set({ isLoading: true, error: null, pendingProfileEmail: null });
    try {
      const previousContext = get().user?.id ?? null;

      // OAuth2 password grant: each user authenticates with their own credentials.
      // The access token is tied to that specific user's account, so each user
      // sees their own data and access level.
      const result = await loginWithCredentials(email, password, rememberMe);
      if (!result.success) {
        logObserveEvent("auth.sign_in_failed", {
          severity: "warn",
          attributes: { reason: "credentials_rejected" },
        });
        set({ error: result.error ?? "Login failed", isLoading: false });
        return false;
      }

      try {
        const user = await applyCapabilitiesToUser(await fetchCurrentUser());
        if (previousContext && previousContext !== user.id) {
          queryClient.clear();
          clearApiCache();
        }
        if (rememberMe) {
          await saveUser(user);
        }
        setCacheUserContext(user.id);
        set({ user, isAuthenticated: true, isLoading: false, pendingProfileEmail: null });
        logObserveEvent("auth.signed_in", { attributes: { remember_me: rememberMe } });
        return true;
      } catch (profileError) {
        // The credentials produced a valid token; only the profile lookup
        // failed. Keep the tokens so a retry can succeed instead of forcing a
        // fresh sign-in (and never wipe a session that is actually valid).
        reportObserveError(profileError, { "error.origin": "auth.profile_load" });
        logObserveEvent("auth.sign_in_failed", {
          severity: "warn",
          attributes: {
            reason: isSessionRejected(profileError) ? "session_rejected" : "profile_load_failed",
          },
        });
        if (isSessionRejected(profileError)) {
          await clearTokens();
          set({
            error: "Your session was rejected. Please sign in again.",
            isLoading: false,
          });
          return false;
        }
        if (__DEV__) {
          console.error(
            "[authStore] profile load failed after login:",
            profileError instanceof Error ? profileError.message : String(profileError),
          );
        }
        set({
          error: "Signed in, but your PADA profile could not be loaded. Tap Retry.",
          isLoading: false,
          pendingProfileEmail: email.trim().toLowerCase(),
        });
        return false;
      }
    } catch (e) {
      await clearTokens();
      const message = e instanceof Error ? e.message : "Unexpected error";
      reportObserveError(e, { "error.origin": "auth.login" });
      logObserveEvent("auth.sign_in_failed", {
        severity: "error",
        attributes: { reason: "unexpected" },
      });
      set({ error: message, isLoading: false });
      return false;
    }
  },

  logout: async () => {
    const userId = get().user?.id;
    const userEmail = get().user?.email;
    if (userId) {
      // Unregister before the tokens are cleared: the edge function needs the
      // caller's TopScore token to prove ownership of the push token.
      await unregisterAllPushTokensForUser(userId).catch(() => {});
    }
    await teardownSession();
    set({ user: null, isAuthenticated: false, error: null, pendingProfileEmail: null });
    logObserveEvent("auth.signed_out");
    if (userEmail) {
      clearLoginRateLimit(userEmail.toLowerCase());
    }
  },

  handleAuthExpired: async () => {
    if (teardownInFlight) return teardownInFlight;
    const userId = get().user?.id;
    const userEmail = get().user?.email;
    teardownInFlight = (async () => {
      try {
        // Best effort: stop pushes for the expired session before its tokens
        // are wiped. The registration path also detaches the device from any
        // previous account, so a retry here is not load-bearing.
        if (userId) {
          await unregisterAllPushTokensForUser(userId).catch(() => {});
        }
        await teardownSession();
      } finally {
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          error: "Your session expired. Please sign in again.",
          pendingProfileEmail: null,
        });
        logObserveEvent("auth.session_expired", { severity: "warn" });
        if (userEmail) clearLoginRateLimit(userEmail.toLowerCase());
        teardownInFlight = null;
      }
    })();
    return teardownInFlight;
  },

  retryPendingProfile: async () => {
    const email = get().pendingProfileEmail;
    if (!email) return false;
    set({ isLoading: true, error: null });
    try {
      const user = await applyCapabilitiesToUser(await fetchCurrentUser());
      await saveUser(user);
      setCacheUserContext(user.id);
      set({ user, isAuthenticated: true, isLoading: false, pendingProfileEmail: null });
      return true;
    } catch (e) {
      if (isSessionRejected(e)) {
        await clearTokens();
        set({
          isAuthenticated: false,
          isLoading: false,
          pendingProfileEmail: null,
          error: "Your session expired. Please sign in again.",
        });
        return false;
      }
      set({
        isLoading: false,
        error: "Still unable to load your PADA profile. Please try again.",
      });
      return false;
    }
  },

  setError: (msg) => set({ error: msg }),

  refreshUser: async () => {
    try {
      const user = await applyCapabilitiesToUser(await fetchCurrentUser());
      await saveUser(user);
      set({ user });
    } catch {
    }
  },

  enableBiometric: async (enable: boolean) => {
    if (enable) {
      const status = await getBiometricStatus();
      if (!status.available) {
        return false;
      }
      const result = await authenticateWithBiometrics("Authenticate to enable biometric login");
      if (!result.success) {
        return false;
      }
    }
    await setBiometricEnabledSetting(enable);
    set({ biometricEnabled: enable });
    return true;
  },

  authenticateWithBiometric: async () => {
    const result = await authenticateWithBiometrics("Authenticate to access your account");
    return result.success;
  },

  checkBiometricAvailability: async () => {
    const status = await getBiometricStatus();
    const enabled = await isBiometricEnabled();
    set({ biometricAvailable: status.available, biometricEnabled: enabled });
  },
}));