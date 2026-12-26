import React from "react";
import { ScrollView, View, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useColors } from "@/lib/tokens";
import { prefetchPadaPage } from "@/lib/prefetch";
import { PADA_PAGES } from "@/lib/padaPages";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Body, EyebrowTight, Subtitle, TileTitle } from "@/components/ui";
import { useMarkInteractive } from "@/lib/observability";

export default function PagesScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  useMarkInteractive();

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <PageHeader title="PADA.org" subtitle="browse PADA pages" back />
      <ScrollView className="flex-1 px-5" showsVerticalScrollIndicator={false}>
        <SectionLabel>PADA pages</SectionLabel>
        <View className="border-t border-surface-border">
          {PADA_PAGES.map((page) => (
            <TouchableOpacity
              key={page.slug}
              onPress={() => router.push(`/p/${page.slug}`)}
              onPressIn={() => prefetchPadaPage(queryClient, page.slug)}
              activeOpacity={0.85}
              className="flex-row items-center gap-3 py-4 border-b border-surface-border"
            >
              <View className="flex-1">
                <EyebrowTight tone="secondary" className="tracking-[0.16em]">
                  {page.eyebrow}
                </EyebrowTight>
                <TileTitle tone="primary" className="text-sm leading-snug mt-1">
                  {page.title}
                </TileTitle>
                <Subtitle tone="secondary" className="mt-1" numberOfLines={2}>
                  {page.description}
                </Subtitle>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.txtSecondary} />
            </TouchableOpacity>
          ))}
        </View>
        <View className="h-8" />
      </ScrollView>
    </SafeAreaView>
  );
}
