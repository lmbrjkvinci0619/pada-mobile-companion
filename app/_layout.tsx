import "../global.css";
import React from "react";
import { useFonts, Inter_300Light, Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from "@expo-google-fonts/inter";
import { Slot } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState, Component, ReactNode } from "react";
import { View, TouchableOpacity, StatusBar, useColorScheme } from "react-native";
import { useAuthStore } from "@/store/authStore";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { queryClient } from "@/lib/queryClient";
import { persistOptions } from "@/lib/queryPersister";
import { setAuthExpiredHandler } from "@/lib/apiClient";
import { reportError, initCrashReporting } from "@/lib/crashReporting";
import { reportObserveError } from "@/lib/observability";
import { ObserveRoot } from "expo-observe";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "@/constants/config";
import { USE_MOCK_DATA } from "@/constants/mockData";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { OfflineBanner } from "@/components/ui/OfflineBanner";
import { EyebrowTight, Body, Label, Title } from "@/components/ui";

SplashScreen.preventAutoHideAsync();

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

function SupabaseWarning() {
  if (supabaseConfigured) return null;
  return (
    <View className="absolute top-12 left-0 right-0 z-50 bg-danger py-2 px-4">
      <EyebrowTight tone="inverse" className="text-center tracking-[0.08em]">
        Announcements and push notifications are unavailable — server not configured.
      </EyebrowTight>
    </View>
  );
}

const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

const errorLog: Array<{ timestamp: string; error: string; stack?: string }> = [];

function logErrorToStorage(error: Error, context?: string): void {
  const entry = {
    timestamp: new Date().toISOString(),
    error: context ? `${context}: ${error.message}` : error.message,
    stack: error.stack,
  };
  errorLog.push(entry);
  if (errorLog.length > 50) errorLog.shift();
  reportError(error, context);
  reportObserveError(error, { "error.context": context ?? "unknown" });
}

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: { componentStack?: string }) {
    logErrorToStorage(error, errorInfo.componentStack);
    if (__DEV__) console.error("ErrorBoundary caught:", error.message, errorInfo.componentStack);
  }

  handleRetry = () => this.setState({ hasError: false, error: undefined });

  render() {
    if (this.state.hasError) {
      return (
        <View className="flex-1 items-center justify-center bg-bg p-6">
          <Title tone="danger" className="mb-2">something went wrong</Title>
          <Body tone="secondary" className="text-center mb-4">
            {this.state.error?.message || "An unexpected error occurred"}
          </Body>
          <TouchableOpacity
            className="bg-primary px-6 py-3"
            onPress={this.handleRetry}
            accessibilityRole="button"
            accessibilityLabel="try again"
            activeOpacity={0.85}
          >
            <Label tone="inverse">try again</Label>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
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

function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_300Light,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });
  const [fontsTimedOut, setFontsTimedOut] = React.useState(false);
  const colorScheme = useColorScheme();
  const isDark = colorScheme === "dark";
  const fontsSettled = fontsLoaded || !!fontError || fontsTimedOut;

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

  const { initialize, isLoading: authLoading } = useAuthStore();
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    setAuthExpiredHandler(() => useAuthStore.getState().handleAuthExpired());
    return () => setAuthExpiredHandler(null);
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

  useEffect(() => {
    if (!fontsSettled) return;
    let cancelled = false;
    const timeout = setTimeout(() => {
      if (__DEV__) console.warn("[Startup] _layout: Auth initialization timed out");
      if (!cancelled) setIsReady(true);
    }, 15000);
    initialize()
      .catch((e) => {
        logErrorToStorage(e instanceof Error ? e : new Error(String(e)), "Auth initialization");
      })
      .finally(() => {
        clearTimeout(timeout);
        if (!cancelled) setIsReady(true);
      });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [fontsSettled, initialize]);

  useEffect(() => {
    if (isReady && !authLoading) SplashScreen.hideAsync();
  }, [isReady, authLoading]);

  if (!fontsSettled || !isReady) return <InitialLoading />;

  return (
    <ErrorBoundary>
      <View className="flex-1">
        <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />
        <OfflineBanner />
        <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
          <MockDataWarning />
          <SupabaseWarning />
          <Slot />
        </PersistQueryClientProvider>
      </View>
    </ErrorBoundary>
  );
}

export default ObserveRoot.wrap(RootLayout);