import { Platform } from "react-native";
import { supabase, isSupabaseConfigured } from "./supabase";
import { sanitizeString } from "@/lib/validation";

export type FeedbackCategory = "bug" | "feature";

export interface FeedbackPayload {
  category: FeedbackCategory;
  subject: string;
  description: string;
  appVersion?: string;
  platform?: string;
  osVersion?: string;
  userId?: string;
}

export interface FeedbackResult {
  ok: boolean;
  error?: string;
}

const MIN_SECONDS_BETWEEN_SUBMISSIONS = 10;
let lastSubmittedAt = 0;

export async function submitFeedback(payload: FeedbackPayload): Promise<FeedbackResult> {
  const subject = sanitizeString(payload.subject);
  const description = sanitizeString(payload.description);

  if (!subject || !description) {
    return { ok: false, error: "Please include both a summary and details." };
  }

  if (!isSupabaseConfigured()) {
    return { ok: false, error: "Feedback is unavailable right now. Please try again later." };
  }

  const now = Date.now();
  if (now - lastSubmittedAt < MIN_SECONDS_BETWEEN_SUBMISSIONS * 1000) {
    return { ok: false, error: "Just sent — please wait a moment before sending another." };
  }

  try {
    const { error } = await supabase.from("feedback").insert({
      category: payload.category,
      subject,
      description,
      app_version: payload.appVersion ?? null,
      platform: payload.platform ?? Platform.OS,
      os_version: payload.osVersion ?? String(Platform.Version),
      topscore_person_id: payload.userId ?? null,
      created_at: new Date().toISOString(),
    });

    if (error) {
      if (__DEV__) console.error("Error submitting feedback:", error);
      return { ok: false, error: "We couldn't send your feedback. Please try again." };
    }

    lastSubmittedAt = now;
    return { ok: true };
  } catch (err) {
    if (__DEV__) console.error("Unexpected error submitting feedback:", err);
    return { ok: false, error: "We couldn't send your feedback. Please try again." };
  }
}
