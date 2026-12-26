import React from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams } from "expo-router";
import InAppBrowser from "@/components/ui/InAppBrowser";
import { findPadaPage } from "@/lib/padaPages";
import { PageHeader } from "@/components/ui/Page";
import { Body } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { FreshnessPill } from "@/components/ui/FreshnessPill";
import { useMarkInteractive } from "@/lib/observability";
import { usePadaPage } from "@/hooks/useApi";
import { useScreenPerf } from "@/hooks/useScreenPerf";

export default function PageDetailScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const page = findPadaPage(String(slug));

  // Snapshot comes from `pada-pages` (sanitized, 7 day staleTime, persisted)
  // so the last copy renders instantly and offline (plan §6.8 / §8.5).
  const {
    data: snapshot,
    isPending,
    isFetching,
    isError,
    dataUpdatedAt,
  } = usePadaPage(page?.slug);
  const hasSnapshot = !!snapshot && snapshot.contentHtml.trim().length > 0;

  useMarkInteractive(!isPending);
  useScreenPerf("/p/[slug]", {
    hasCache: hasSnapshot,
    isFresh: hasSnapshot && !isFetching && !isPending,
    interactive: !isPending,
  });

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
      {hasSnapshot && (
        <View className="px-5 pb-2">
          <FreshnessPill
            updatedAt={dataUpdatedAt}
            isFetching={isFetching}
            isError={isError}
          />
        </View>
      )}
      {hasSnapshot ? (
        <InAppBrowser url={page.url} snapshotHtml={snapshot?.contentHtml} />
      ) : isPending ? (
        <View className="px-5 pt-4 gap-3">
          <Skeleton height={28} width="70%" />
          <Skeleton height={16} width="95%" />
          <Skeleton height={16} width="88%" />
          <Skeleton height={16} width="92%" />
          <Skeleton height={16} width="60%" />
          <Skeleton height={180} radius={6} />
        </View>
      ) : (
        // No snapshot available (edge function unreachable): fall back to the
        // live in-app browser.
        <InAppBrowser url={page.url} />
      )}
    </SafeAreaView>
  );
}
