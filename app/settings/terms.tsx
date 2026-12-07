import React from "react";
import { View, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Card } from "@/components/ui/Card";
import { Body, Subtitle, EyebrowTight } from "@/components/ui";

const SECTIONS: { title: string; body: string }[] = [
  {
    title: "1. Hobby Project Disclaimer",
    body: "PadaHub Mobile Companion is an independent, non-commercial hobby project built for Philadelphia Area Disc Alliance (PADA) players. It is not officially affiliated with, sponsored by, or endorsed by PADA or TopScore.",
  },
  {
    title: "2. Companion Access & Official Records",
    body: "This app connects to your existing pada.org (TopScore) account to display your teams, schedules, events, and game details. Official league registrations, waivers, payments, rosters, and standings remain governed by pada.org and TopScore.",
  },
  {
    title: "3. Acceptable Use",
    body: "You agree to use the app respectfully and only for your own legitimate league participation, team communication, and authorized score reporting or coordinator alerts.",
  },
  {
    title: "4. No Warranties",
    body: "This software is provided \"as is\" without warranty of any kind. Game times, field assignments, and scores should always be double-checked on pada.org if anything looks out of date.",
  },
  {
    title: "5. Contact",
    body: "Questions, bug reports, feature requests, and takedown requests can be submitted from the app via Settings → Report a Bug & Request a Feature.",
  },
];

export default function TermsOfServiceScreen() {
  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title="terms of service"
        subtitle="hobby project"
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
            Plain-language terms for using the PadaHub Mobile Companion app.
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
