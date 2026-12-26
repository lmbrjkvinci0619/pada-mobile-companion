import "../global.css";
import React from "react";
import { useFonts, Inter_300Light, Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from "@expo-google-fonts/inter";
import { Slot } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import { AppState, View, TouchableOpacity, StatusBar, useColorScheme, ActivityIndicator } from "react-native";
import { useAuthStore } from "@/store/authStore";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { useIsRestoring } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { resolveColdStartDeepLink, useColdStartDeepLink } from "@/lib/deepLink";
import { prefetchDeepLinkTarget } from "@/lib/prefetch";
import { persistOptions } from "@/lib/queryPersister";
import { setAuthExpiredHandler } from "@/lib/apiClient";
import { reportError, initCrashReporting } from "@/lib/crashReporting";
import { AppRoot, reportObserveError } from "@/lib/observability";
import { initPerf, stopPerf, trackPerf } from "@/lib/perf";
import type { ObserveErrorBoundaryFallbackProps } from "expo-observe";
import { isApiConfigured } from "@/lib/edge";
import { USE_MOCK_DATA } from "@/constants/mockData";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { OfflineBanner } from "@/components/ui/OfflineBanner";
import { EyebrowTight, Body, Label, Title } from "@/components/ui";

SplashScreen.preventAutoHideAsync();

const PROCESS_STARTED_AT = Date.now();

function MockDataWarning() {
  if (!USE_MOCK_DATA) return null;
  return (
    <View className="absolute top-12 left-0 right-0 z-50 bg-warning py-2 px-4">
      <EyebrowTight tone="primary" className="text-center tracking-[0.2em]">
        Mock data mode is no longer supported — this build is using live data.
      </EyebrowTight>
    </View>
  );
}

function ApiWarning() {
  if (apiConfigured) return null;
  return (
    <View className="absolute top-12 left-0 right-0 z-50 bg-danger py-2 px-4">
      <EyebrowTight tone="inverse" className="text-center tracking-[0.08em]">
        Announcements and push notifications are unavailable — server not configured.
      </EyebrowTight>
    </View>
  );
}

const apiConfigured = isApiConfigured();

/**
 * Rendered by `ObserveRoot` in place of the app when a render error escapes.
 * Observe records the error with its React component stack; the effect below
 * adds it to the local crash journal and dismisses the splash screen so the
 * message is visible even when startup never completed.
 */
function RenderErrorFallback({ error, resetError }: ObserveErrorBoundaryFallbackProps) {
  const message = error instanceof Error ? error.message : String(error);

  useEffect(() => {
    reportError(error, "React render");
    void SplashScreen.hideAsync().catch(() => {});
  }, [error]);

  return (
    <View className="flex-1 items-center justify-center bg-bg p-6">
      <Title tone="danger" className="mb-2">something went wrong</Title>
      <Body tone="secondary" className="text-center mb-4">
        {message || "An unexpected error occurred"}
      </Body>
      <TouchableOpacity
        className="bg-primary px-6 py-3"
        onPress={resetError}
        accessibilityRole="button"
        accessibilityLabel="try again"
        activeOpacity={0.85}
      >
        <Label tone="inverse">try again</Label>
      </TouchableOpacity>
    </View>
  );
}

function InitialLoading() {
  return (
    <View className="flex-1 bg-bg">
      <LoaderBar visible />
      <View className="flex-1 items-center justify-center">
        <EyebrowTight tone="muted" className="tracking-[0.2em]">starting up</EyebrowTight>
      </View>
    </View>
  );
}

/**
 * Shown when biometric login is enabled and the cold-start prompt was
 * cancelled or failed. Cached content stays hidden until unlock succeeds.
 */
function LockedScreen() {
  const lockError = useAuthStore((s) => s.lockError);
  const biometricType = useAuthStore((s) => s.biometricType);
  const unlockWithBiometrics = useAuthStore((s) => s.unlockWithBiometrics);
  const logout = useAuthStore((s) => s.logout);
  const [busy, setBusy] = useState(false);

  const handleUnlock = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await unlockWithBiometrics();
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await logout();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="flex-1 items-center justify-center bg-bg p-6">
      <View className="w-full max-w-sm items-center gap-4">
        <Title className="text-center">PADA Buddy is locked</Title>
        <Body tone="secondary" className="text-center">
          {lockError ?? `Authenticate${biometricType ? ` with ${biometricType.replace(/_/g, " ")}` : ""} to continue.`}
        </Body>
        <TouchableOpacity
          className="bg-primary px-6 py-3 w-full items-center"
          onPress={handleUnlock}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="unlock with biometrics"
          activeOpacity={0.85}
        >
          {busy ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Label tone="inverse">unlock</Label>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          className="px-6 py-3 w-full items-center"
          onPress={handleSignOut}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="sign out"
          activeOpacity={0.7}
        >
          <EyebrowTight tone="muted" className="tracking-[0.2em]">sign out</EyebrowTight>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function renderObserveFallback(props: ObserveErrorBoundaryFallbackProps) {
  return <RenderErrorFallback {...props} />;
}

interface AppShellProps {
  fontsSettled: boolean;
  fontsLoaded: boolean;
  fontError: Error | null;
}

/**
 * Runs inside `PersistQueryClientProvider` so query-cache hydration starts on
 * the very first render, in parallel with fonts, SecureStore reads and the
 * biometric prompt.
 */
function AppShell({ fontsSettled, fontsLoaded }: AppShellProps) {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const isRestoring = useIsRestoring();
  const [sawHydrating, setSawHydrating] = useState(!isRestoring);
  const [firstFrameTracked, setFirstFrameTracked] = useState(false);
  const backgroundedAtRef = useRef<number | null>(null);

  // `app.foreground` (plan §5.1): time spent in background before returning
  // to the active state.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background" || next === "inactive") {
        if (backgroundedAtRef.current === null) backgroundedAtRef.current = Date.now();
      } else if (next === "active" && backgroundedAtRef.current !== null) {
        trackPerf("app.foreground", { durationMs: Date.now() - backgroundedAtRef.current });
        backgroundedAtRef.current = null;
      }
    });
    return () => subscription.remove();
  }, []);

  const startupReady = fontsSettled && status !== "restoring" && !isRestoring;
  const coldStartLink = useColdStartDeepLink();

  // Deep-link/notification cold launch: prefetch only the target query once
  // the session is unlocked (Home bootstrap is skipped inside the hook).
  useEffect(() => {
    if (status === "authenticated" && coldStartLink.target) {
      prefetchDeepLinkTarget(queryClient, coldStartLink.target, user?.id);
    }
  }, [status, coldStartLink.target, user?.id]);

  useEffect(() => {
    if (!fontsSettled) return;
    trackPerf("cold_start.phase", {
      durationMs: Date.now() - PROCESS_STARTED_AT,
      attrs: { phase: "fonts", ok: fontsLoaded },
    });
  }, [fontsSettled, fontsLoaded]);

  useEffect(() => {
    if (isRestoring || sawHydrating) return;
    trackPerf("cold_start.phase", {
      durationMs: Date.now() - PROCESS_STARTED_AT,
      attrs: { phase: "cache_hydrate" },
    });
    setSawHydrating(true);
  }, [isRestoring, sawHydrating]);

  useEffect(() => {
    if (startupReady) {
      void SplashScreen.hideAsync().catch(() => {});
    }
  }, [startupReady]);

  const routesVisible = startupReady && status !== "revalidating";

  useEffect(() => {
    if (!routesVisible || firstFrameTracked) return;
    setFirstFrameTracked(true);
    trackPerf("cold_start.phase", {
      durationMs: Date.now() - PROCESS_STARTED_AT,
      attrs: { phase: "first_frame" },
    });
  }, [routesVisible, firstFrameTracked]);

  const isDark = useColorScheme() === "dark";

  let content: React.ReactNode;
  if (!fontsSettled || status === "restoring" || isRestoring) {
    content = <InitialLoading />;
  } else if (status === "locked") {
    content = <LockedScreen />;
  } else if (status === "revalidating" && !user) {
    content = <InitialLoading />;
  } else {
    content = <Slot />;
  }

  return (
    <View className="flex-1">
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />
      <OfflineBanner />
      <MockDataWarning />
      <ApiWarning />
      {content}
    </View>
  );
}

function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_300Light,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });
  const [fontsTimedOut, setFontsTimedOut] = React.useState(false);
  const fontsSettled = fontsLoaded || !!fontError || fontsTimedOut;
  const initialize = useAuthStore((s) => s.initialize);

  React.useEffect(() => {
    if (fontError && __DEV__) {
      console.error("[Startup] _layout: Font loading failed, using system fonts:", fontError.message);
    }
  }, [fontError]);

  React.useEffect(() => {
    if (fontsSettled) return;
    const timer = setTimeout(() => {
      if (__DEV__) console.warn("[Startup] _layout: Font loading timed out, proceeding");
      setFontsTimedOut(true);
    }, 10000);
    return () => clearTimeout(timer);
  }, [fontsSettled]);

  useEffect(() => {
    setAuthExpiredHandler(() => useAuthStore.getState().handleAuthExpired());
    return () => setAuthExpiredHandler(null);
  }, []);

  useEffect(() => {
    initPerf();
    // Start cold-start deep-link detection in parallel with everything else.
    void resolveColdStartDeepLink();
    return () => stopPerf();
  }, []);

  useEffect(() => {
    void initCrashReporting();
    // React Native installs this global hook itself; chaining keeps its default
    // behaviour (and any tool already hooked) while journalling the error.
    const errorUtils = (globalThis as { ErrorUtils?: { getGlobalHandler?: () => (e: Error, isFatal?: boolean) => void; setGlobalHandler?: (h: (e: Error, isFatal?: boolean) => void) => void } }).ErrorUtils;
    const previous = errorUtils?.getGlobalHandler?.();
    errorUtils?.setGlobalHandler?.((error, isFatal) => {
      reportError(error, isFatal ? "fatal" : "uncaught");
      previous?.(error, isFatal);
    });
    return () => {
      if (previous) errorUtils?.setGlobalHandler?.(previous);
    };
  }, []);

  // Start auth restore + biometric unlock immediately, in parallel with fonts
  // and query-cache hydration (no `fontsSettled` gate).
  useEffect(() => {
    initialize().catch((e) => {
      const error = e instanceof Error ? e : new Error(String(e));
      reportError(error, "Auth initialization");
      reportObserveError(error, { "error.origin": "startup.auth" });
    });
  }, [initialize]);

  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <AppShell fontsSettled={fontsSettled} fontsLoaded={fontsLoaded} fontError={fontError ?? null} />
    </PersistQueryClientProvider>
  );
}

export default function Root() {
  return (
    <AppRoot errorBoundaryFallback={renderObserveFallback}>
      <RootLayout />
    </AppRoot>
  );
}
