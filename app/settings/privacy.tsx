import React from "react";
import { View, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Card } from "@/components/ui/Card";
import { Body, Subtitle, EyebrowTight } from "@/components/ui";

const SECTIONS: { title: string; body: string }[] = [
  {
    title: "1. No Data Selling or Advertising",
    body: "PadaHub is a personal hobby project. It does not sell, rent, monetize, or share your personal information with advertisers or data brokers. There are no ads. To keep the app fast and stable, it sends pseudonymous performance and crash diagnostics to Expo Observe: screen timings, error stack traces, app and device type, and a random per-install identifier. Those reports never include your name, email, credentials, or the content you view.",
  },
  {
    title: "2. How Your PADA.org Data Is Used",
    body: "When you sign in with your pada.org account, the app fetches your profile, teams, games, and events directly from the official TopScore API solely to display them on your screen.",
  },
  {
    title: "3. On-Device Storage",
    body: "Your PADA.org access token and cached session profile are stored locally on your device using encrypted storage (SecureStore) so you stay signed in. Logging out removes these stored credentials.",
  },
  {
    title: "4. Optional Notifications & Alerts",
    body: "If you enable notifications, your Expo push token and notification preferences are stored in our secure cloud backend solely to deliver the alerts and announcements you opted into. Bug reports and feature requests you submit in-app are stored in the same backend. No other personal data is collected or used.",
  },
  {
    title: "5. Your Control & Contact",
    body: "You can disable push notifications at any time in Notification Settings or log out to clear local credentials. For any privacy questions or deletion requests, use the in-app feedback form (Settings → Report a Bug & Request a Feature).",
  },
];

export default function PrivacyPolicyScreen() {
  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title="privacy policy"
        subtitle="your data"
        back={() => router.back()}
      />

      <ScrollView
        className="flex-1"
        contentContainerClassName="px-5 pt-4 pb-10"
        showsVerticalScrollIndicator={false}
      >
        <View className="mb-4">
          <EyebrowTight tone="secondary">last updated · december 2026</EyebrowTight>
          <Subtitle tone="secondary" className="mt-1">
            This is a hobby project that does not use your data for anything beyond running the app.
          </Subtitle>
        </View>

        <View className="gap-4">
          {SECTIONS.map((section) => (
            <View key={section.title}>
              <SectionLabel>{section.title}</SectionLabel>
              <Card variant="default">
                <Card.Content>
                  <Body tone="primary" className="text-sm leading-6">
                    {section.body}
                  </Body>
                </Card.Content>
              </Card>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
