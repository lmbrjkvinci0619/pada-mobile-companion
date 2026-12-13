import React from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams } from "expo-router";
import InAppBrowser from "@/components/ui/InAppBrowser";
import { findPadaPage } from "@/lib/padaPages";
import { PageHeader } from "@/components/ui/Page";
import { Body } from "@/components/ui";
import { useMarkInteractive } from "@/lib/observability";

export default function PageDetailScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const page = findPadaPage(String(slug));
  useMarkInteractive();

  if (!page) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
        <PageHeader title="PADA.org" back />
        <View className="flex-1 items-center justify-center p-6">
          <Body tone="secondary" className="text-sm mt-2 text-center">
            This page could not be found.
          </Body>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <PageHeader title={page.title} subtitle="PADA.org" back />
      <InAppBrowser url={page.url} />
    </SafeAreaView>
  );
}
