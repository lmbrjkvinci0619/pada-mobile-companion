import React, { useState } from "react";
import {
  View,
  ScrollView,
  TextInput,
  Alert,
  Platform,
  KeyboardAvoidingView,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import Constants from "expo-constants";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useSubmitFeedback } from "@/hooks/useApi";
import { useColors } from "@/lib/tokens";
import { logObserveEvent, reportObserveError } from "@/lib/observability";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/SegmentedControl";
import { Eyebrow, EyebrowTight, Subtitle } from "@/components/ui";

type FeedbackCategory = "bug" | "feature";

export default function FeedbackScreen() {
  const colors = useColors();
  const { user } = useAuthStore();
  const submitFeedback = useSubmitFeedback();
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const isSending = submitFeedback.isPending;

  const appVersion = Constants.expoConfig?.version ?? "1.0.0";
  const categoryLabel = category === "bug" ? "Bug Report" : "Feature Request";

  const handleSubmit = () => {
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

    submitFeedback.mutate(
      {
        category,
        subject: trimmedSubject,
        description: trimmedDescription,
        appVersion,
        platform: Platform.OS,
        osVersion: String(Platform.Version),
        userId: user?.id,
      },
      {
        onSuccess: (result) => {
          if (result.ok) {
            logObserveEvent("feedback.submitted", { attributes: { category } });
            setSubject("");
            setDescription("");
            Alert.alert(
              "Thanks!",
              `Your ${categoryLabel.toLowerCase()} was sent to the PADA Buddy team.`
            );
            return;
          }
          Alert.alert("Unable to Send", result.error ?? "Please try again.");
        },
        onError: (error) => {
          reportObserveError(error, { "error.origin": "feedback.submit" });
          Alert.alert("Unable to Send", "We couldn't send your feedback. Please try again.");
        },
      }
    );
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
              <Ionicons name="cloud-upload-outline" size={20} color={colors.primary} />
              <View className="flex-1">
                <Subtitle tone="primary" className="font-medium">
                  Sent securely to the team
                </Subtitle>
                <Subtitle tone="secondary" className="mt-0.5">
                  Reports and feature ideas are stored in our secure cloud backend along with basic
                  app/device info.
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
            label={isSending ? "Sending..." : `Send ${categoryLabel}`}
            onPress={handleSubmit}
            disabled={isSending}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
