jest.mock("@/services/auth", () => ({
  saveTokens: jest.fn(async () => {}),
  loadTokens: jest.fn(async () => null),
  clearTokens: jest.fn(async () => {}),
  saveUser: jest.fn(async () => {}),
  loadUser: jest.fn(async () => null),
  loginWithCredentials: jest.fn(async () => ({ success: true })),
  ensureFreshSession: jest.fn(async () => true),
  getValidAccessToken: jest.fn(async () => "token"),
  isTokenExpired: jest.fn(() => false),
  getLastAuthFailure: jest.fn(() => "none"),
}));

jest.mock("@/services/topscore", () => ({
  fetchCurrentUser: jest.fn(async () => ({ id: "u1", email: "player@pada.org" })),
}));

jest.mock("@/services/capabilities", () => ({
  fetchResolvedTeamRoles: jest.fn(async () => ({})),
  syncTeamMembers: jest.fn(async () => true),
  applyCapabilitiesToUser: jest.fn(async (user: unknown) => user),
  applyCachedCapabilitiesToUser: jest.fn(async (user: unknown) => ({ user })),
  refreshCapabilitiesForUser: jest.fn(async () => null),
  loadCapabilitySnapshot: jest.fn(async () => null),
  isCapabilityFresh: jest.fn(() => false),
  clearCapabilitySnapshot: jest.fn(async () => {}),
}));

jest.mock("@/lib/queryClient", () => ({
  queryClient: { clear: jest.fn(async () => {}) },
}));

jest.mock("@/lib/queryPersister", () => ({
  clearPersistedQueries: jest.fn(async () => {}),
}));

jest.mock("@/lib/apiClient", () => ({
  clearCache: jest.fn(),
  setCacheUserContext: jest.fn(),
}));

jest.mock("@/services/announcements", () => ({
  unregisterAllPushTokensForUser: jest.fn(async () => {}),
}));

jest.mock("@/store/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ resetSettings: jest.fn() }) },
}));

jest.mock("@/services/sessionCredentials", () => ({
  clearCredentialEnvelope: jest.fn(async () => {}),
  loadCredentialEnvelope: jest.fn(),
}));

jest.mock("@/lib/observability", () => ({
  logObserveEvent: jest.fn(),
  reportObserveError: jest.fn(),
}));

jest.mock("@/lib/perf", () => ({
  trackPerf: jest.fn(),
}));

jest.mock("@/lib/biometricAuth", () => ({
  isBiometricEnabled: jest.fn(async () => false),
  setBiometricEnabled: jest.fn(async () => {}),
  authenticateWithBiometrics: jest.fn(async () => ({ success: true })),
  getBiometricStatus: jest.fn(async () => ({
    available: true,
    enrolled: true,
    biometricType: "fingerprint",
  })),
}));

jest.mock("@/lib/validation", () => ({
  clearLoginRateLimit: jest.fn(),
}));

import {
  loadTokens,
  loadUser,
  ensureFreshSession,
  clearTokens,
  getLastAuthFailure,
  isTokenExpired,
} from "@/services/auth";
import { loadCredentialEnvelope } from "@/services/sessionCredentials";
import { isBiometricEnabled } from "@/lib/biometricAuth";
import { queryClient } from "@/lib/queryClient";
import { useAuthStore, type AuthStatus } from "@/store/authStore";
import type { AuthTokens, User } from "@/types";

const tokens: AuthTokens = {
  accessToken: "access",
  expiresAt: Date.now() + 3600_000,
  scope: "user",
};

const cachedUser = {
  id: "u1",
  email: "player@pada.org",
  firstName: "Ada",
  lastName: "Lovelace",
} as User;

function resetStore(patch: Partial<ReturnType<typeof useAuthStore.getState>> = {}) {
  useAuthStore.setState({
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
    ...patch,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  resetStore();
  (loadTokens as jest.Mock).mockResolvedValue(null);
  (loadUser as jest.Mock).mockResolvedValue(null);
  (ensureFreshSession as jest.Mock).mockResolvedValue(true);
  (isBiometricEnabled as jest.Mock).mockResolvedValue(false);
  (getLastAuthFailure as jest.Mock).mockReturnValue("none");
  (isTokenExpired as jest.Mock).mockReturnValue(false);
});

describe("auth state transitions", () => {
  it("signed out when no local session exists", async () => {
    await useAuthStore.getState().restoreLocalSession();
    const state = useAuthStore.getState();
    expect(state.status).toBe("signed_out");
    expect(state.isAuthenticated).toBe(false);
    expect(state.isLoading).toBe(false);
  });

  it("restores cached user to authenticated without a biometric prompt when disabled", async () => {
    (loadTokens as jest.Mock).mockResolvedValue(tokens);
    (loadUser as jest.Mock).mockResolvedValue(cachedUser);

    await useAuthStore.getState().restoreLocalSession();
    const state = useAuthStore.getState();
    expect(state.status).toBe("authenticated");
    expect(state.isAuthenticated).toBe(true);
    expect(state.isLoading).toBe(false);
    expect(state.user?.id).toBe("u1");
    expect(loadCredentialEnvelope).not.toHaveBeenCalled();
  });

  it("holds cached content at 'locked' until biometric unlock succeeds", async () => {
    (loadTokens as jest.Mock).mockResolvedValue(tokens);
    (loadUser as jest.Mock).mockResolvedValue(cachedUser);
    (isBiometricEnabled as jest.Mock).mockResolvedValue(true);
    (loadCredentialEnvelope as jest.Mock).mockResolvedValue({
      state: "ok",
      credentials: { email: "player@pada.org", password: "secret" },
    });

    await useAuthStore.getState().restoreLocalSession();
    let state = useAuthStore.getState();
    expect(state.status).toBe("locked");
    expect(state.isAuthenticated).toBe(false);
    expect(state.biometricType).toBe("fingerprint");
    expect(loadCredentialEnvelope).not.toHaveBeenCalled();

    await expect(useAuthStore.getState().unlockWithBiometrics()).resolves.toBe(true);
    state = useAuthStore.getState();
    expect(state.status).toBe("authenticated");
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.id).toBe("u1");
    expect(loadCredentialEnvelope).toHaveBeenCalledTimes(1);
  });

  it("stays locked and surfaces an error when the biometric prompt is cancelled", async () => {
    (loadTokens as jest.Mock).mockResolvedValue(tokens);
    (loadUser as jest.Mock).mockResolvedValue(cachedUser);
    (isBiometricEnabled as jest.Mock).mockResolvedValue(true);
    (loadCredentialEnvelope as jest.Mock).mockResolvedValue({ state: "denied" });

    await useAuthStore.getState().restoreLocalSession();
    await expect(useAuthStore.getState().unlockWithBiometrics()).resolves.toBe(false);

    const state = useAuthStore.getState();
    expect(state.status).toBe("locked");
    expect(state.isAuthenticated).toBe(false);
    expect(state.lockError).toMatch(/cancelled/i);
    expect(clearTokens).not.toHaveBeenCalled();
  });

  it("initialize with biometrics prompts exactly once and then revalidates in the background", async () => {
    (loadTokens as jest.Mock).mockResolvedValue(tokens);
    (loadUser as jest.Mock).mockResolvedValue(cachedUser);
    (isBiometricEnabled as jest.Mock).mockResolvedValue(true);
    (loadCredentialEnvelope as jest.Mock).mockResolvedValue({
      state: "ok",
      credentials: { email: "player@pada.org", password: "secret" },
    });

    await useAuthStore.getState().initialize();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const state = useAuthStore.getState();
    expect(state.status).toBe("authenticated");
    expect(loadCredentialEnvelope).toHaveBeenCalledTimes(1);
    expect(ensureFreshSession).toHaveBeenCalled();
  });

  it("keeps the cached user when revalidation fails for a transient/offline reason", async () => {
    resetStore({
      user: cachedUser,
      isAuthenticated: false,
      isLoading: true,
      status: "revalidating" as AuthStatus,
    });
    (ensureFreshSession as jest.Mock).mockResolvedValue(false);
    (getLastAuthFailure as jest.Mock).mockReturnValue("transient");

    await useAuthStore.getState().revalidateSession();

    const state = useAuthStore.getState();
    expect(state.status).toBe("authenticated");
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.id).toBe("u1");
    expect(clearTokens).not.toHaveBeenCalled();
  });

  it("tears the session down when the server rejects the credentials", async () => {
    resetStore({ user: cachedUser, isAuthenticated: true, isLoading: false, status: "authenticated" });
    (ensureFreshSession as jest.Mock).mockResolvedValue(false);
    (getLastAuthFailure as jest.Mock).mockReturnValue("invalid");

    await useAuthStore.getState().revalidateSession();

    const state = useAuthStore.getState();
    expect(state.status).toBe("signed_out");
    expect(state.user).toBeNull();
    expect(clearTokens).toHaveBeenCalled();
    expect(queryClient.clear).toHaveBeenCalled();
  });

  it("does not revalidate while locked", async () => {
    resetStore({ user: cachedUser, isAuthenticated: false, isLoading: false, status: "locked" });
    await useAuthStore.getState().revalidateSession();
    expect(ensureFreshSession).not.toHaveBeenCalled();
  });
});
