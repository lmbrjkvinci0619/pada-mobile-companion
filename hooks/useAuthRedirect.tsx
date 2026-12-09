import { useEffect, useRef } from "react";
import { router } from "expo-router";
import { useAuthStore } from "@/store/authStore";

export function useAuthRedirect(): void {
  const { isAuthenticated, isLoading } = useAuthStore();
  const redirected = useRef(false);

  useEffect(() => {
    // Re-arm once the session recovers so a later sign-out can redirect again.
    if (isAuthenticated) {
      redirected.current = false;
      return;
    }
    if (isLoading || redirected.current) return;
    redirected.current = true;
    try {
      router.replace("/(auth)/login");
    } catch (error) {
      // Redirect failed (e.g. navigator not ready); allow a retry on next render.
      redirected.current = false;
      if (__DEV__) console.warn("[useAuthRedirect] redirect failed:", error);
    }
  }, [isAuthenticated, isLoading]);
}
