import { create } from "zustand";
import type { User } from "@/types";
import {
  saveTokens,
  loadTokens,
  clearTokens,
  saveUser,
  loadUser,
  loginWithCredentials,
} from "@/services/auth";
import { fetchCurrentUser } from "@/services/topscore";
import { fetchUserCapabilities, applyCapabilitiesToUser, fetchResolvedTeamRoles } from "@/services/capabilities";
import { queryClient } from "@/lib/queryClient";
import { clearCache as clearApiCache, setCacheUserContext } from "@/lib/apiClient";
import { clearLoginRateLimit } from "@/lib/validation";
import { unregisterAllPushTokensForUser } from "@/services/announcements";
import { useSettingsStore } from "@/store/settingsStore";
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

  initialize: () => Promise<void>;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<boolean>;
  logout: () => Promise<void>;
  setError: (msg: string | null) => void;
  refreshUser: () => Promise<void>;
  enableBiometric: (enable: boolean) => Promise<boolean>;
  authenticateWithBiometric: () => Promise<boolean>;
  checkBiometricAvailability: () => Promise<void>;
}

let initializeRunId = 0;

/**
 * Refresh server-derived capabilities (org admin, coordinator) and merge them
 * onto the cached profile. The TopScore profile payload itself carries no
 * permission names, so these flags can only come from the capability endpoint.
 */
async function refreshCapabilities(user: User): Promise<void> {
  try {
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
      // Staff seed the team-role mirror on login so captains can post without
      // needing coordinator API access of their own.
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
          getBiometricStatus().then(s => s.available).catch(() => false),
          isBiometricEnabled().catch(() => false),
        ]);

        if (isStale()) return;

        if (tokens) {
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
              biometricEnabled
            });
            void refreshCapabilities(cachedUser);
          } else {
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
                biometricEnabled
              });
            } catch (e) {
              if (isStale()) return;
              if (__DEV__) console.error("[Startup] authStore: fetchCurrentUser failed:", e instanceof Error ? e.message : String(e));
              set({
                isAuthenticated: false,
                isLoading: false,
                biometricAvailable,
                biometricEnabled
              });
            }
          }
        } else {
          set({ isAuthenticated: false, isLoading: false, biometricAvailable, biometricEnabled });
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
    set({ isLoading: true, error: null });
    try {
      const previousContext = get().user?.id ?? null;

      // OAuth2 password grant: each user authenticates with their own credentials.
      // The access token is tied to that specific user's account, so each user
      // sees their own data and access level.
      const result = await loginWithCredentials(email, password, rememberMe);
      if (!result.success) {
        set({ error: result.error ?? "Login failed", isLoading: false });
        return false;
      }

      const user = await applyCapabilitiesToUser(await fetchCurrentUser());
      if (previousContext && previousContext !== user.id) {
        queryClient.clear();
        clearApiCache();
      }
      if (rememberMe) {
        await saveUser(user);
      }
      setCacheUserContext(user.id);
      set({ user, isAuthenticated: true, isLoading: false });
      return true;
    } catch (e) {
      // Credentials may have been saved before the profile fetch failed —
      // wipe them so we never strand a session the UI considers logged out.
      await clearTokens();
      const message = e instanceof Error ? e.message : "Unexpected error";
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
    await clearTokens();
    await queryClient.clear();
    clearApiCache();
    setCacheUserContext(null);
    useSettingsStore.getState().resetSettings();
    set({ user: null, isAuthenticated: false, error: null });
    if (userEmail) {
      clearLoginRateLimit(userEmail.toLowerCase());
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