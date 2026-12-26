import { useEffect } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useAuthStore } from "@/store/authStore";
import { ensureFreshSession, getLastAuthFailure, saveUser } from "@/services/auth";
import { refreshCapabilitiesForUser } from "@/services/capabilities";

/**
 * Keep a remembered session alive across long background periods.
 *
 * TopScore access tokens last an hour and cannot be refreshed with OAuth, so a
 * device that sat in the background overnight would come back with a dead
 * token. On foreground we renew *only* when the token is actually stale —
 * `getValidAccessToken` returns the cached token otherwise, so the common case
 * costs nothing and never triggers a biometric prompt.
 *
 * Capabilities (team roles, org flags) follow their own 12 h / 24 h cache TTL:
 * `refreshCapabilitiesForUser` is a no-op while the AsyncStorage snapshot is
 * fresh, so foregrounding within the TTL makes no network calls.
 */
export function useSessionRefresh(): void {
  const status = useAuthStore((s) => s.status);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const active = isAuthenticated && status === "authenticated";

  useEffect(() => {
    if (!active) return;

    let disposed = false;
    let inFlight = false;

    const refresh = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      try {
        const usable = await ensureFreshSession();
        if (!usable) {
          if (!disposed && getLastAuthFailure() === "invalid") {
            await useAuthStore.getState().handleAuthExpired();
          }
          return;
        }
        const userId = useAuthStore.getState().user?.id;
        if (userId) {
          // No-op while the capability snapshot is within its TTL. When it
          // does refresh, merge changed role flags onto the signed-in user and
          // persist them so the UI reflects role changes without a restart.
          try {
            const capabilities = await refreshCapabilitiesForUser(userId);
            if (disposed || !capabilities) return;
            const currentUser = useAuthStore.getState().user;
            if (!currentUser || currentUser.id !== userId) return;
            const isAdmin = capabilities.isOrgAdmin || currentUser.isAdmin;
            const isCoordinator = capabilities.isCoordinator || currentUser.isCoordinator;
            if (isAdmin !== currentUser.isAdmin || isCoordinator !== currentUser.isCoordinator) {
              const updated = { ...currentUser, isAdmin, isCoordinator };
              await saveUser(updated);
              useAuthStore.setState((state) =>
                state.user?.id === updated.id ? { user: updated } : {},
              );
            }
          } catch {
            // Capability refresh is best-effort; foreground refresh still succeeds.
          }
        }
      } catch {
        // A transient failure is not a reason to sign the user out; the next
        // API call will retry.
      } finally {
        inFlight = false;
      }
    };

    const handleChange = (next: AppStateStatus) => {
      if (next === "active") void refresh();
    };

    const subscription = AppState.addEventListener("change", handleChange);
    return () => {
      disposed = true;
      subscription.remove();
    };
  }, [active]);
}
