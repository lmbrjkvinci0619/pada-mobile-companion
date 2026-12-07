import React, { useState } from "react";
import {
  View,
  ScrollView,
  TextInput,
  Alert,
  Linking,
  Platform,
  Share,
  KeyboardAvoidingView,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import Constants from "expo-constants";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useColors } from "@/lib/tokens";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/SegmentedControl";
import { Body, Eyebrow, EyebrowTight, Subtitle } from "@/components/ui";

const FEEDBACK_EMAIL = "michaelsvinci@gmail.com";

type FeedbackCategory = "bug" | "feature";

export default function FeedbackScreen() {
  const colors = useColors();
  const { user } = useAuthStore();
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [isSending, setIsSending] = useState(false);

  const appVersion = Constants.expoConfig?.version ?? "1.0.0";
  const categoryLabel = category === "bug" ? "Bug Report" : "Feature Request";

  const buildEmailBody = () => {
    const lines = [
      description.trim(),
      "",
      "---",
      `Type: ${categoryLabel}`,
      `App Version: ${appVersion}`,
      `Platform: ${Platform.OS} ${String(Platform.Version)}`,
      ...(user?.id ? [`User ID: ${user.id}`] : []),
    ];
    return lines.join("\n");
  };

  const handleSubmit = async () => {
    const trimmedSubject = subject.trim();
    const trimmedDescription = description.trim();

    if (!trimmedSubject) {
      Alert.alert("Missing Subject", "Please enter a brief summary.");
      return;
    }
    if (!trimmedDescription) {
      Alert.alert("Missing Details", "Please describe the bug or feature request.");
      return;
    }

    const fullSubject = `[PadaHub ${categoryLabel}] ${trimmedSubject}`;
    const fullBody = buildEmailBody();
    const mailtoUrl = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(fullSubject)}&body=${encodeURIComponent(fullBody)}`;

    setIsSending(true);
    try {
      const canOpen = await Linking.canOpenURL(mailtoUrl);
      if (canOpen) {
        await Linking.openURL(mailtoUrl);
        setSubject("");
        setDescription("");
      } else {
        await Share.share({
          title: fullSubject,
          message: `To: ${FEEDBACK_EMAIL}\nSubject: ${fullSubject}\n\n${fullBody}`,
        });
      }
    } catch {
      try {
        await Share.share({
          title: fullSubject,
          message: `To: ${FEEDBACK_EMAIL}\nSubject: ${fullSubject}\n\n${fullBody}`,
        });
      } catch {
        Alert.alert(
          "Unable to Open Email",
          `Please send your ${categoryLabel.toLowerCase()} directly to ${FEEDBACK_EMAIL}.`,
        );
      }
    } finally {
      setIsSending(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title="feedback"
        subtitle="report a bug & request a feature"
        back={() => router.back()}
      />

      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          className="flex-1"
          contentContainerClassName="px-5 pt-4 pb-10"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Card variant="default" className="mb-5">
            <Card.Content className="flex-row items-start gap-3">
              <Ionicons name="mail-outline" size={20} color={colors.primary} />
              <View className="flex-1">
                <Subtitle tone="primary" className="font-medium">
                  Direct to the developer
                </Subtitle>
                <Subtitle tone="secondary" className="mt-0.5">
                  Reports and feature ideas are sent to {FEEDBACK_EMAIL} with basic app/device info.
                </Subtitle>
              </View>
            </Card.Content>
          </Card>

          <SectionLabel>type</SectionLabel>
          <View className="mb-5">
            <Segmented
              options={[
                { key: "bug", label: "bug report" },
                { key: "feature", label: "feature request" },
              ]}
              value={category}
              onChange={setCategory}
            />
          </View>

          <View className="mb-5">
            <Eyebrow tone="secondary" className="mb-2">
              Summary
            </Eyebrow>
            <TextInput
              className="bg-surface-raised border border-surface-border text-txt-primary text-sm px-4 py-3"
              placeholder={
                category === "bug"
                  ? "e.g., Schedule score not showing on game card"
                  : "e.g., Add filter by field location"
              }
              placeholderTextColor={colors.txtMuted}
              value={subject}
              onChangeText={setSubject}
              editable={!isSending}
              maxLength={120}
            />
          </View>

          <View className="mb-6">
            <Eyebrow tone="secondary" className="mb-2">
              Details
            </Eyebrow>
            <TextInput
              className="bg-surface-raised border border-surface-border text-txt-primary text-sm px-4 py-3 min-h-[160px]"
              placeholder={
                category === "bug"
                  ? "What happened, what did you expect, and which screen were you on?"
                  : "Describe the feature and how it would help you on game days."
              }
              placeholderTextColor={colors.txtMuted}
              value={description}
              onChangeText={setDescription}
              multiline
              textAlignVertical="top"
              editable={!isSending}
              maxLength={2000}
            />
          </View>

          <Card variant="default" className="mb-6">
            <Card.Content className="gap-1">
              <EyebrowTight tone="secondary">included diagnostics</EyebrowTight>
              <Subtitle tone="muted">
                App v{appVersion} · {Platform.OS} {String(Platform.Version)}
                {user?.id ? ` · User #${user.id}` : ""}
              </Subtitle>
            </Card.Content>
          </Card>

          <Button
            label={isSending ? "Opening Email..." : `Send ${categoryLabel}`}
            onPress={handleSubmit}
            disabled={isSending}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
