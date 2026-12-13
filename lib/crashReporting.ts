import AsyncStorage from "@react-native-async-storage/async-storage";
import { redactSensitiveText } from "@/lib/redaction";

/**
 * Lightweight crash/error journal.
 *
 * The ErrorBoundary previously kept errors in an in-memory array, so a fatal
 * error vanished on relaunch. This persists the most recent errors so a
 * developer or a future crash reporter can inspect what happened. It is
 * deliberately local-only: no error payload leaves the device.
 *
 * Messages and stacks are redacted before they are written, so a copied log or
 * a device backup cannot expose an email, bearer token, or secret query value.
 */

const ERROR_LOG_KEY = "padahub_error_log";
const MAX_ENTRIES = 20;

export interface ErrorLogEntry {
  timestamp: string;
  message: string;
  context?: string;
  stack?: string;
}

let memoryLog: ErrorLogEntry[] = [];

function toEntry(error: unknown, context?: string): ErrorLogEntry {
  if (error instanceof Error) {
    return {
      timestamp: new Date().toISOString(),
      message: redactSensitiveText(error.message),
      context: context ? redactSensitiveText(context) : undefined,
      stack: error.stack ? redactSensitiveText(error.stack) : undefined,
    };
  }
  return {
    timestamp: new Date().toISOString(),
    message: redactSensitiveText(String(error)),
    context: context ? redactSensitiveText(context) : undefined,
  };
}

/** Record an error in memory and asynchronously persist it. */
export function reportError(error: unknown, context?: string): void {
  const entry = toEntry(error, context);
  memoryLog = [entry, ...memoryLog].slice(0, MAX_ENTRIES);

  if (__DEV__) {
    console.error("Error logged:", entry);
  }

  void persist();
}

async function persist(): Promise<void> {
  try {
    await AsyncStorage.setItem(ERROR_LOG_KEY, JSON.stringify(memoryLog));
  } catch {
    // Persisting diagnostics must never itself throw.
  }
}

/** Load the persisted journal into memory (called once at startup). */
export async function initCrashReporting(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(ERROR_LOG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ErrorLogEntry[];
      if (Array.isArray(parsed)) {
        memoryLog = parsed.slice(0, MAX_ENTRIES);
      }
    }
  } catch {
    // Corrupt log: start fresh.
  }
}

export function getRecentErrors(): ErrorLogEntry[] {
  return [...memoryLog];
}

export async function clearErrorLog(): Promise<void> {
  memoryLog = [];
  try {
    await AsyncStorage.removeItem(ERROR_LOG_KEY);
  } catch {
    // Nothing to clear.
  }
}
