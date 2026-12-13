import React, { useMemo } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams } from "expo-router";
import InAppBrowser, { hostFromUrl, sanitizeWebUrl } from "@/components/ui/InAppBrowser";
import { PageHeader } from "@/components/ui/Page";
import { Body } from "@/components/ui";
import { useMarkInteractive } from "@/lib/observability";

export default function BrowseScreen() {
  const params = useLocalSearchParams<{ url?: string; title?: string }>();
  const url = useMemo(() => sanitizeWebUrl(params.url), [params.url]);
  const host = useMemo(() => hostFromUrl(url), [url]);
  useMarkInteractive();

  if (!url) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
        <PageHeader title="pada.org" back />
        <View className="flex-1 items-center justify-center px-6">
          <Body tone="secondary" className="text-center">
            That link could not be opened inside the app.
          </Body>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <PageHeader title={params.title || host} subtitle={host} back />
      <InAppBrowser url={url} />
    </SafeAreaView>
  );
}
