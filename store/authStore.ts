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
  getValidAccessToken,
  isTokenExpired,
  getLastAuthFailure,
} from "@/services/auth";
import { fetchCurrentUser } from "@/services/topscore";
import {
  syncTeamMembers,
  applyCapabilitiesToUser,
  applyCachedCapabilitiesToUser,
  refreshCapabilitiesForUser,
  loadCapabilitySnapshot,
  isCapabilityFresh,
  clearCapabilitySnapshot,
} from "@/services/capabilities";
import { queryClient } from "@/lib/queryClient";
import { clearPersistedQueries } from "@/lib/queryPersister";
import { clearCache as clearApiCache, setCacheUserContext } from "@/lib/apiClient";
import { ApiError, isAuthError } from "@/lib/errors";
import { clearLoginRateLimit } from "@/lib/validation";
import { unregisterAllPushTokensForUser } from "@/services/announcements";
import { useSettingsStore } from "@/store/settingsStore";
import { clearCredentialEnvelope, loadCredentialEnvelope } from "@/services/sessionCredentials";
import { logObserveEvent, reportObserveError } from "@/lib/observability";
import { trackPerf } from "@/lib/perf";
import {
  isBiometricEnabled,
  setBiometricEnabled as setBiometricEnabledSetting,
  authenticateWithBiometrics,
  getBiometricStatus,
} from "@/lib/biometricAuth";

export type AuthStatus = "restoring" | "locked" | "revalidating" | "authenticated" | "signed_out";

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  status: AuthStatus;
  lockError: string | null;
  error: string | null;
  biometricAvailable: boolean;
  biometricEnabled: boolean;
  /** "fingerprint" | "facial_recognition" | "iris" | null (for the locked screen). */
  biometricType: string | null;
  /** Set when credentials were accepted but the profile could not be loaded. */
  pendingProfileEmail: string | null;

  initialize: () => Promise<void>;
  /** Local-only restore: SecureStore token read + cached user + capability cache. No network. */
  restoreLocalSession: () => Promise<void>;
  /** Cold-start biometric gate. Unlocks the credential envelope once for the whole session. */
  unlockWithBiometrics: () => Promise<boolean>;
  /** Background session validation/renewal + profile/capability refresh. Never blocks first paint. */
  revalidateSession: () => Promise<void>;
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
let unlockInFlight: Promise<boolean> | null = null;
let revalidateInFlight: Promise<void> | null = null;
let teardownInFlight: Promise<void> | null = null;
let lastTokenCheckHadExpiredToken = false;

function isSessionRejected(error: unknown): boolean {
  return isAuthError(error) || (error instanceof ApiError && error.status === 401);
}

function hasUsableCachedUser(user: User | null): user is User {
  return Boolean(user && user.id && user.id !== "undefined");
}

/**
 * Clear every piece of local state tied to the signed-in user. Used by logout
 * and by the terminal-401 path so a signed-out device can never render another
 * user's cached data.
 */
async function teardownSession(userId?: string | null): Promise<void> {
  await clearTokens();
  await clearCredentialEnvelope();
  await clearCapabilitySnapshot(userId);
  await queryClient.clear();
  await clearPersistedQueries();
  clearApiCache();
  setCacheUserContext(null);
  useSettingsStore.getState().resetSettings();
}

/**
 * Refresh server-derived capabilities (org admin, coordinator) and merge them
 * onto the cached profile. Capability work is never on the critical path:
 * cached snapshots are applied synchronously at restore, and the network
 * refresh only runs when the snapshot is older than the TTL.
 */
async function refreshCapabilities(user: User): Promise<void> {
  try {
    const cached = await loadCapabilitySnapshot(user.id);
    if (cached) {
      const applied = await applyCachedCapabilitiesToUser(user);
      useAuthStore.setState((state) =>
        state.user?.id === applied.user.id ? { user: applied.user } : {},
      );
      if (isCapabilityFresh(cached)) return;
    }

    const capabilities = await refreshCapabilitiesForUser(user.id);
    if (!capabilities) return;

    const currentUser = useAuthStore.getState().user;
    if (!currentUser || currentUser.id !== user.id) return;
    const updated: User = {
      ...currentUser,
      isAdmin: capabilities.isOrgAdmin || currentUser.isAdmin,
      isCoordinator: capabilities.isCoordinator || currentUser.isCoordinator,
    };
    await saveUser(updated);
    useAuthStore.setState((state) =>
      state.user?.id === updated.id ? { user: updated } : {},
    );
    if (
      (capabilities.isOrgAdmin || capabilities.isCoordinator) &&
      Object.keys(capabilities.teamRoles).length === 0
    ) {
      // Staff with an empty mirror seed the whole team-role mirror once so
      // captains who have not opened the app yet get roles on their next call.
      void syncTeamMembers();
    }
  } catch {
    // Capability refresh is best-effort; the server remains authoritative.
  }
}

function runAfterInteractions(task: () => void): void {
  // Plan §6.2/§6.9: keep capability work off the critical path. React Native
  // 0.88 removed InteractionManager from core in favour of
  // requestIdleCallback; fall back to a macrotask when unavailable.
  const requestIdle = (globalThis as {
    requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
  }).requestIdleCallback;
  if (typeof requestIdle === "function") {
    requestIdle(() => task(), { timeout: 2000 });
    return;
  }
  setTimeout(task, 0);
}

function scheduleCapabilityRefresh(user: User): void {
  runAfterInteractions(() => {
    const state = useAuthStore.getState();
    if (!state.isAuthenticated || state.user?.id !== user.id) return;
    void refreshCapabilities(state.user ?? user);
  });
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,
  status: "restoring",
  lockError: null,
  error: null,
  biometricAvailable: false,
  biometricEnabled: false,
  biometricType: null,
  pendingProfileEmail: null,

  initialize: async () => {
    // Single-flight: a second call while one is in flight joins the same work.
    const runId = ++initializeRunId;
    const isStale = () => runId !== initializeRunId;
    set({ isLoading: true, status: "restoring", lockError: null });

    const initPromise = (async () => {
      try {
        await get().restoreLocalSession();
        if (isStale()) return;
        if (get().status === "locked") {
          await get().unlockWithBiometrics();
          if (isStale()) return;
        }
        const settled = get();
        if (settled.status === "authenticated") {
          // Let the first cached frame render before any network validation.
          void get().revalidateSession();
        }
      } catch (e) {
        if (isStale()) return;
        if (__DEV__) console.error("[Startup] authStore: initialize() error:", e instanceof Error ? e.message : String(e));
        set({ isAuthenticated: false, isLoading: false, status: "signed_out" });
      }
    })();

    const timeout = new Promise<"timed-out">((resolve) =>
      setTimeout(() => resolve("timed-out"), 15000),
    );

    const outcome = await Promise.race([initPromise.then(() => "done" as const), timeout]);
    if (outcome === "timed-out" && !isStale() && get().status === "restoring") {
      // Fail open to a signed-out state so the UI never hangs on the splash
      // screen; the background init may still complete and flip state later.
      set({ isLoading: false, isAuthenticated: false, status: "signed_out" });
    }
  },

  restoreLocalSession: async () => {
    const runId = initializeRunId;
    const isStale = () => runId !== initializeRunId;
    const startedAt = Date.now();
    try {
      const [tokens, cachedUser, biometric, biometricEnabled] = await Promise.all([
        loadTokens(),
        loadUser(),
        getBiometricStatus().catch(() => ({ available: false, enrolled: false, biometricType: null })),
        isBiometricEnabled().catch(() => false),
      ]);
      if (isStale()) return;

      set({
        biometricAvailable: biometric.available,
        biometricEnabled,
        biometricType: biometric.biometricType,
      });

      if (!tokens) {
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          status: "signed_out",
          pendingProfileEmail: null,
        });
        return;
      }

      if (tokens.scope === "app") {
        // A client-credentials token identifies the OAuth key owner, not
        // this device's user. Wipe it so no API call keeps running as the
        // key owner, then leave the device signed out.
        await clearTokens();
        if (isStale()) return;
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          status: "signed_out",
        });
        return;
      }

      let restoredUser: User | null = hasUsableCachedUser(cachedUser) ? cachedUser : null;
      if (restoredUser) {
        try {
          const applied = await applyCachedCapabilitiesToUser(restoredUser);
          restoredUser = applied.user;
        } catch {
          // Ignore a corrupt capability snapshot; the user still restores.
        }
      }
      if (isStale()) return;

      if (biometricEnabled) {
        // Mandatory cold-start gate: hold the cached profile until the single
        // biometric prompt releases the credential envelope. No cached content
        // is routed before unlock succeeds.
        set({
          user: restoredUser,
          isAuthenticated: false,
          isLoading: false,
          status: "locked",
          lockError: null,
          pendingProfileEmail: null,
        });
        trackPerf("cold_start.phase", {
          durationMs: Date.now() - startedAt,
          attrs: { phase: "local_session" },
        });
        return;
      }

      if (restoredUser) {
        const previousContext = get().user?.id ?? null;
        if (previousContext && previousContext !== restoredUser.id) {
          queryClient.clear();
          await clearPersistedQueries();
          await clearCapabilitySnapshot(previousContext);
          clearApiCache();
        }
        setCacheUserContext(restoredUser.id);
        set({
          user: restoredUser,
          isAuthenticated: true,
          isLoading: false,
          status: "authenticated",
          lockError: null,
          pendingProfileEmail: null,
        });
      } else {
        // Tokens exist but no cached profile: validate in the background and
        // show the startup loader until the profile arrives (or is rejected).
        set({
          user: null,
          isAuthenticated: false,
          isLoading: true,
          status: "revalidating",
        });
        void get().revalidateSession();
      }
      trackPerf("cold_start.phase", {
        durationMs: Date.now() - startedAt,
        attrs: { phase: "local_session" },
      });
    } catch (e) {
      if (isStale()) return;
      if (__DEV__) console.error("[Startup] authStore: restoreLocalSession error:", e instanceof Error ? e.message : String(e));
      set({ isAuthenticated: false, isLoading: false, status: "signed_out" });
    }
  },

  unlockWithBiometrics: async () => {
    if (unlockInFlight) return unlockInFlight;

    unlockInFlight = (async () => {
      const promptStartedAt = Date.now();
      let result: Awaited<ReturnType<typeof loadCredentialEnvelope>>;
      try {
        result = await loadCredentialEnvelope();
      } catch {
        result = { state: "denied" };
      }

      trackPerf("cold_start.phase", {
        durationMs: Date.now() - promptStartedAt,
        attrs: { phase: "biometric_prompt", ok: result.state === "ok" },
      });

      if (result.state === "ok") {
        const current = get();
        if (hasUsableCachedUser(current.user)) {
          setCacheUserContext(current.user.id);
          set({
            user: current.user,
            isAuthenticated: true,
            isLoading: false,
            status: "authenticated",
            lockError: null,
            pendingProfileEmail: null,
          });
          void get().revalidateSession();
          return true;
        }

        // Unlocked but no cached profile on this device: fetch it now.
        set({
          isAuthenticated: true,
          isLoading: true,
          status: "revalidating",
          lockError: null,
        });
        await get().revalidateSession();
        return get().status === "authenticated";
      }

      set({
        isAuthenticated: false,
        isLoading: false,
        status: "locked",
        lockError:
          result.state === "denied"
            ? "Biometric authentication was cancelled. Tap to try again."
            : "Biometric login is no longer available. Sign out and sign in again.",
      });
      return false;
    })();

    try {
      return await unlockInFlight;
    } finally {
      unlockInFlight = null;
    }
  },

  revalidateSession: async () => {
    if (revalidateInFlight) return revalidateInFlight;

    revalidateInFlight = (async () => {
      const stateAtStart = get();
      if (stateAtStart.status === "signed_out" || stateAtStart.status === "locked") return;

      // Determine whether a renewal is about to run so the token_refresh phase
      // is only measured when it is meaningful.
      let willRenew = false;
      try {
        const tokens = await loadTokens();
        willRenew = Boolean(tokens && isTokenExpired(tokens));
      } catch {
        willRenew = false;
      }
      lastTokenCheckHadExpiredToken = willRenew;
      const refreshStartedAt = Date.now();

      let usable = false;
      try {
        usable = await ensureFreshSession();
      } catch {
        usable = false;
      }

      if (willRenew) {
        trackPerf("cold_start.phase", {
          durationMs: Date.now() - refreshStartedAt,
          attrs: { phase: "token_refresh", ok: usable },
        });
      }

      if (usable) {
        const hadExpired = lastTokenCheckHadExpiredToken;
        const current = get();
        if (hadExpired) {
          // Token was renewed in the background (using the in-memory envelope
          // unlocked at cold start — no second biometric prompt).
          trackPerf("cold_start.phase", { durationMs: Date.now() - refreshStartedAt, attrs: { phase: "renewed" } });
        }
        if (hasUsableCachedUser(current.user)) {
          if (current.status !== "authenticated" || current.isLoading) {
            setCacheUserContext(current.user.id);
            set({
              isAuthenticated: true,
              isLoading: false,
              status: "authenticated",
              pendingProfileEmail: null,
            });
          }
          if (current.status !== "locked") scheduleCapabilityRefresh(current.user);
          return;
        }

        try {
          const freshUser = await fetchCurrentUser();
          const userWithCapabilities = await applyCapabilitiesToUser(freshUser, { force: true });
          await saveUser(userWithCapabilities);
          setCacheUserContext(userWithCapabilities.id);
          set({
            user: userWithCapabilities,
            isAuthenticated: true,
            isLoading: false,
            status: "authenticated",
            pendingProfileEmail: null,
          });
        } catch (e) {
          if (__DEV__) console.error("[Startup] authStore: fetchCurrentUser failed:", e instanceof Error ? e.message : String(e));
          if (isSessionRejected(e)) {
            await clearTokens();
            set({
              user: null,
              isAuthenticated: false,
              isLoading: false,
              status: "signed_out",
            });
          } else {
            // Transient profile failure with a usable token: keep the session
            // alive so the next request can recover.
            set({
              isLoading: false,
              status: get().status === "revalidating" ? "signed_out" : get().status,
            });
          }
        }
        return;
      }

      // Renewal failed or no valid token.
      const failure = getLastAuthFailure();
      const current = get();
      if (failure === "transient") {
        // Offline / broker down is not proof the session is dead: keep the
        // cached user on the offline view and let the next request renew.
        if (hasUsableCachedUser(current.user)) {
          setCacheUserContext(current.user.id);
          set({
            user: current.user,
            isAuthenticated: true,
            isLoading: false,
            status: "authenticated",
            pendingProfileEmail: null,
          });
          if (current.status !== "locked") scheduleCapabilityRefresh(current.user);
        } else {
          set({
            user: null,
            isAuthenticated: false,
            isLoading: false,
            status: "signed_out",
          });
        }
        return;
      }

      // Rejected session: clear local state like a terminal 401.
      await get().handleAuthExpired();
    })();

    try {
      await revalidateInFlight;
    } finally {
      revalidateInFlight = null;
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
        set({ error: result.error ?? "Login failed", isLoading: false, status: "signed_out" });
        return false;
      }

      try {
        const user = await applyCapabilitiesToUser(await fetchCurrentUser(), {
          force: true,
          forceRoleSync: true,
        });
        if (previousContext !== user.id) {
          queryClient.clear();
          await clearPersistedQueries();
          if (previousContext) await clearCapabilitySnapshot(previousContext);
          clearApiCache();
        }
        if (rememberMe) {
          await saveUser(user);
        }
        setCacheUserContext(user.id);
        set({
          user,
          isAuthenticated: true,
          isLoading: false,
          status: "authenticated",
          lockError: null,
          pendingProfileEmail: null,
        });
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
            status: "signed_out",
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
          status: "signed_out",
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
      set({ error: message, isLoading: false, status: "signed_out" });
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
    await teardownSession(userId);
    set({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      status: "signed_out",
      error: null,
      lockError: null,
      pendingProfileEmail: null,
    });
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
        await teardownSession(userId);
      } finally {
        set({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          status: "signed_out",
          lockError: null,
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
      const user = await applyCapabilitiesToUser(await fetchCurrentUser(), {
        force: true,
        forceRoleSync: true,
      });
      await saveUser(user);
      setCacheUserContext(user.id);
      set({
        user,
        isAuthenticated: true,
        isLoading: false,
        status: "authenticated",
        pendingProfileEmail: null,
      });
      return true;
    } catch (e) {
      if (isSessionRejected(e)) {
        await clearTokens();
        set({
          isAuthenticated: false,
          isLoading: false,
          status: "signed_out",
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
    const status = await getBiometricStatus().catch(() => null);
    set({ biometricEnabled: enable, biometricType: status?.biometricType ?? get().biometricType });
    return true;
  },

  authenticateWithBiometric: async () => {
    const result = await authenticateWithBiometrics("Authenticate to access your account");
    return result.success;
  },

  checkBiometricAvailability: async () => {
    const status = await getBiometricStatus();
    const enabled = await isBiometricEnabled();
    set({ biometricAvailable: status.available, biometricEnabled: enabled, biometricType: status.biometricType });
  },
}));
