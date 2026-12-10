import React, { useState, useCallback } from "react";
import { View, ScrollView, Alert, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, type Href } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useTeams, useUser } from "@/hooks/useApi";
import { getUserPermissionLabel } from "@/lib/permissions";
import { formatPlayerName } from "@/lib/roster";
import { useColors } from "@/lib/tokens";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ListRow } from "@/components/ui/ListRow";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { PageHeader, SectionLabel, IconChip } from "@/components/ui/Page";
import { Title, Body, EyebrowTight } from "@/components/ui";
import { EXTERNAL_URLS, openUrl } from "@/lib/urlUtils";
import Constants from "expo-constants";

const appVersion = Constants.expoConfig?.version ?? "1.0.0";

export default function UserSettingsScreen() {
  useAuthRedirect();
  const colors = useColors();
  const { user, isAuthenticated } = useAuthStore();
  const { data: liveUser, isLoading, refetch } = useUser({
    queryKey: ["auth", "user"],
    enabled: isAuthenticated,
  });
  const activeUser = liveUser ?? user;
  const { data: myTeams = [] } = useTeams({
    personId: activeUser?.id,
    active: true,
    perPage: 100,
  });
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  const handleLogout = () => {
    Alert.alert(
      "Log Out",
      "Are you sure you want to log out?",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Log Out", style: "destructive", onPress: () => useAuthStore.getState().logout() },
      ],
    );
  };

  if (!isAuthenticated) {
    return (
      <SafeAreaView className="flex-1 bg-bg items-center justify-center">
        <Ionicons name="person-circle-outline" size={64} color={colors.txtMuted} />
        <Body tone="muted" className="mt-4">
          Please log in to view settings
        </Body>
        <Button label="Log In" onPress={() => router.push("/(auth)/login")} className="mt-4" />
      </SafeAreaView>
    );
  }

  const fullName =
    formatPlayerName(`${activeUser?.firstName ?? ""} ${activeUser?.lastName ?? ""}`.trim()) || "PADA Member";
  const locationText = [activeUser?.city, activeUser?.state].filter(Boolean).join(", ");
  const hasEmergencyContact = !!activeUser?.emergencyContact;

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader title="profile" subtitle="pada.org account" back={() => router.back()} />
      <LoaderBar visible={(isLoading && !activeUser) || refreshing} />

      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
      >
        <View className="px-5 py-6 items-center bg-surface border-b border-surface-border">
          <Avatar
            name={fullName}
            uri={activeUser?.avatarUrl}
            size="xl"
          />

          <Title tone="primary" size="sm" className="text-[20px] mt-4" style={{ textTransform: "none" }}>
            {fullName}
          </Title>

          <View className="bg-surface-overlay px-3 py-1 mt-3">
            <EyebrowTight tone="primaryAccent" className="text-[10px] tracking-[0.2em]">
              {getUserPermissionLabel(activeUser, myTeams)}
            </EyebrowTight>
          </View>
          {activeUser?.email ? (
            <Body tone="secondary" className="text-xs mt-2">
              {activeUser.email}
            </Body>
          ) : null}
        </View>

        <View className="px-5 mt-5 pb-2">
          <SectionLabel>account</SectionLabel>
          <Card variant="default">
            <ListRow
              icon={<IconChip name="mail-outline" color={colors.secondary} />}
              title="Email"
              subtitle={activeUser?.email || "Not set"}
            />
            <ListRow
              icon={<IconChip name="call-outline" color={colors.success} />}
              title="Phone"
              subtitle={activeUser?.phone || "Not set"}
            />
            <ListRow
              icon={<IconChip name="location-outline" color={colors.primary} />}
              title="Location"
              subtitle={locationText || "Not set"}
              last={!hasEmergencyContact}
            />
            {hasEmergencyContact && (
              <ListRow
                icon={<IconChip name="medkit-outline" color={colors.danger} />}
                title="Emergency Contact"
                subtitle={activeUser?.emergencyContact}
                last
              />
            )}
          </Card>
        </View>

        <View className="px-5 mt-5 pb-2">
          <SectionLabel>preferences</SectionLabel>
          <Card variant="default">
            <ListRow
              icon={<IconChip name="notifications-outline" color={colors.warning} />}
              title="Notifications"
              subtitle="Manage push and in-app notifications"
              onPress={() => router.push("/settings/notifications")}
              last
            />
          </Card>
        </View>

        <View className="px-5 mt-5 pb-2">
          <SectionLabel>support</SectionLabel>
          <Card variant="default">
            <ListRow
              icon={<IconChip name="help-circle-outline" color={colors.warning} />}
              title="Help Center"
              subtitle="FAQs and support articles"
              onPress={() => openUrl(EXTERNAL_URLS.help)}
            />
            <ListRow
              icon={<IconChip name="bug-outline" color={colors.danger} />}
              title="Report a Bug & Request a Feature"
              subtitle="Report a bug or request a feature"
              onPress={() => router.push("/settings/feedback" as Href)}
            />
            <ListRow
              icon={<IconChip name="document-text-outline" color={colors.txtSecondary} />}
              title="Terms of Service"
              subtitle="Read our terms"
              onPress={() => router.push("/settings/terms" as Href)}
            />
            <ListRow
              icon={<IconChip name="shield-outline" color={colors.txtSecondary} />}
              title="Privacy Policy"
              subtitle="How we handle your data"
              onPress={() => router.push("/settings/privacy" as Href)}
              last
            />
          </Card>
        </View>

        <View className="px-5 pb-8 mt-5">
          <Button variant="ghost" label="Log Out" onPress={handleLogout} className="border-danger" />
        </View>

        <View className="items-center pb-8">
          <EyebrowTight tone="muted" className="tracking-[0.2em]">
            PADA mobile companion v{appVersion}
          </EyebrowTight>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
