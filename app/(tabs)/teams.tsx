import React, { useState, useCallback } from "react";
import { FlatList, View, TouchableOpacity, RefreshControl } from "react-native";

import { SafeAreaView } from "react-native-safe-area-context";
import { router, Redirect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useTeams } from "@/hooks/useApi";
import { useColors } from "@/lib/tokens";
import { useMarkInteractive } from "@/lib/observability";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/Page";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { TeamName, Body, Eyebrow, Subtitle, EyebrowTight } from "@/components/ui";
import { Segmented } from "@/components/ui/SegmentedControl";
import { RemoteImage } from "@/components/ui/RemoteImage";
import type { Team } from "@/types";

const TEAM_ACCENT_KEYS = ["primary", "secondary", "success", "warning", "magenta", "purple"] as const;
type AccentKey = (typeof TEAM_ACCENT_KEYS)[number];

function teamAccentKey(id: string): AccentKey {
  let code = 0;
  for (let i = 0; i < id.length; i++) code += id.charCodeAt(i);
  return TEAM_ACCENT_KEYS[code % TEAM_ACCENT_KEYS.length];
}

const TeamCard = React.memo(function TeamCard({ team, onPress }: { team: Team; onPress: () => void }) {
  const colors = useColors();
  const accent = team.color ?? colors[teamAccentKey(team.id)];
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.85} className="mb-4">
      <Card variant="raised" className="overflow-hidden">
        <View style={{ backgroundColor: accent }}>
          <View className="p-4 flex-row items-start justify-between gap-3">
            {team.logoUrl && (
              <RemoteImage
                uri={team.logoUrl}
                style={{ width: 44, height: 44 }}
                contentFit="contain"
                fallbackIcon="shield-outline"
                accessibilityLabel={team.name}
              />
            )}
            <View className="flex-1">
              <EyebrowTight style={{ color: colors.txtInverse }} className="tracking-[0.2em]">
                {team.sport ?? "Ultimate"}
              </EyebrowTight>
              <TeamName style={{ color: colors.txtInverse }} numberOfLines={1}>
                {team.name.toLowerCase()}
              </TeamName>
            </View>
            {team.season && (
              <View className="px-3 py-0.5" style={{ backgroundColor: colors.surfaceRaised }}>
                <EyebrowTight style={{ color: colors.primary }}>{team.season}</EyebrowTight>
              </View>
            )}
          </View>
        </View>

        {(team.division || team.isRegistered !== undefined || team.roster) && (
          <Card.Content>
            {(team.division || team.isRegistered !== undefined) && (
              <View className="flex-row items-center justify-between">
                {team.division ? (
                  <EyebrowTight tone="secondary">{team.division}</EyebrowTight>
                ) : (
                  <View />
                )}
                {team.isRegistered !== undefined && (
                  <Badge
                    label={team.isRegistered ? "on roster" : "not on roster"}
                    variant={team.isRegistered ? "success" : "ghost"}
                  />
                )}
              </View>
            )}

            {team.roster && (
              <View className="flex-row items-center gap-4 mt-3 pt-3 border-t border-surface-border">
                <View className="flex-row items-center gap-1.5">
                  <Ionicons name="people" size={14} color={colors.txtSecondary} />
                  <Subtitle tone="secondary">
                    {`${team.roster.length} members`}
                  </Subtitle>
                </View>
              </View>
            )}
          </Card.Content>
        )}
      </Card>
    </TouchableOpacity>
  );
});

export default function TeamsScreen() {
  const { user, isAuthenticated } = useAuthStore();
  const [scope, setScope] = useState<"active" | "all">("active");
  const { data: teams = [], isLoading, refetch } = useTeams({
    personId: user?.id,
    active: scope === "active",
    perPage: 100,
  });
  const [refreshing, setRefreshing] = useState(false);
  const colors = useColors();

  useMarkInteractive(!isLoading);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  if (!isAuthenticated) {
    return <Redirect href="/(auth)/login" />;
  }

  if (isLoading && !refreshing) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
        <PageHeader title="my teams" subtitle="PADA.org" />
        <LoaderBar visible />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <PageHeader title="my teams" subtitle="pada.org" />

      <LoaderBar visible={refreshing} />

      <View className="px-5 pt-3 pb-2">
        <Segmented
          options={[
            { key: "active", label: "current" },
            { key: "all", label: "all teams" },
          ]}
          value={scope}
          onChange={setScope}
        />
      </View>

      <FlatList
        data={teams}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <TeamCard team={item} onPress={() => router.push(`/teams/${item.id}`)} />
        )}
        contentContainerClassName="px-5 pb-8 pt-2"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
        initialNumToRender={5}
        maxToRenderPerBatch={5}
        windowSize={5}
        removeClippedSubviews
        ListEmptyComponent={
          <View className="mt-8">
            <EmptyState
              icon="people-outline"
              title={scope === "active" ? "no current teams" : "no teams found"}
              subtitle={
                scope === "active"
                  ? "You are not on an active team right now. Check All Teams for past seasons."
                  : "Register on the PADA.org website to see your teams here."
              }
              accent="muted"
            />
          </View>
        }
      />
    </SafeAreaView>
  );
}