import { useEffect } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useAuthStore } from "@/store/authStore";
import { ensureFreshSession, getLastAuthFailure } from "@/services/auth";

/**
 * Keep a remembered session alive across long background periods.
 *
 * TopScore access tokens last an hour and cannot be refreshed with OAuth, so a
 * device that sat in the background overnight would come back with a dead
 * token. On foreground we renew *only* when the token is actually stale —
 * `getValidAccessToken` returns the cached token otherwise, so the common case
 * costs nothing and never triggers a biometric prompt.
 */
export function useSessionRefresh(): void {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  useEffect(() => {
    if (!isAuthenticated) return;

    let disposed = false;
    let inFlight = false;

    const refresh = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      try {
        const usable = await ensureFreshSession();
        if (!usable && !disposed && getLastAuthFailure() === "invalid") {
          await useAuthStore.getState().handleAuthExpired();
        }
      } catch {
        // A transient failure is not a reason to sign the user out; the next
        // API call will retry.
      } finally {
        inFlight = false;
      }
    };

    const handleChange = (status: AppStateStatus) => {
      if (status === "active") void refresh();
    };

    const subscription = AppState.addEventListener("change", handleChange);
    return () => {
      disposed = true;
      subscription.remove();
    };
  }, [isAuthenticated]);
}
