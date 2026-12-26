import { Platform } from "react-native";
import { invokeEdge, isApiConfigured } from "@/lib/edge";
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

  if (!isApiConfigured()) {
    return { ok: false, error: "Feedback is unavailable right now. Please try again later." };
  }

  const now = Date.now();
  if (now - lastSubmittedAt < MIN_SECONDS_BETWEEN_SUBMISSIONS * 1000) {
    return { ok: false, error: "Just sent — please wait a moment before sending another." };
  }

  try {
    const { error } = await invokeEdge("feedback", {
      category: payload.category,
      subject,
      description,
      appVersion: payload.appVersion,
      platform: payload.platform ?? Platform.OS,
      osVersion: payload.osVersion ?? String(Platform.Version),
      userId: payload.userId,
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
