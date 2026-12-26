import { Platform } from "react-native";
import { getStoredItem, setStoredItem, deleteStoredItem } from "@/lib/secureStore";
import { storage } from "@/lib/storage";
import { getBiometricStatus } from "@/lib/biometricAuth";

/**
 * Strategy A session renewal.
 *
 * TopScore's password grant issues no refresh token and rejects the
 * `refresh_token` grant, so an access token cannot be renewed with OAuth. To
 * keep a signed-in user signed in, the app may retain an encrypted credential
 * envelope and replay the password grant when the token expires.
 *
 * The envelope is written with `requireAuthentication: true`, so the OS
 * (Keychain / Keystore) requires biometrics or the device passcode to read it
 * back. It is never written on web, and never when the device has no enrolled
 * biometrics — in that case the app falls back to a prefilled re-login.
 */

const ENVELOPE_KEY = "padahub_credential_envelope";
const LAST_EMAIL_KEY = "padahub_last_email";
const ENVELOPE_VERSION = 1;
const AUTH_PROMPT = "Sign in to PADA Buddy";

interface CredentialEnvelope {
  v: number;
  email: string;
  password: string;
  savedAt: number;
}

export interface CredentialEnvelopeData {
  email: string;
  password: string;
}

/**
 * Decrypted envelope for the current app session. Once the OS has released it
 * (cold-start biometric unlock, silent renewal, or the login that saved it) it
 * stays in memory so a later token renewal never prompts the user twice.
 * Cleared on logout/teardown and never written anywhere in plaintext.
 */
let unlockedEnvelope: CredentialEnvelopeData | null = null;

export function hasUnlockedEnvelope(): boolean {
  return unlockedEnvelope !== null;
}

/** Drop the in-memory copy without touching the OS-protected envelope. */
export function lockCredentialEnvelope(): void {
  unlockedEnvelope = null;
}

/**
 * Distinguishes "no envelope saved" from "the OS would not release it". The
 * latter must not destroy the session: a cancelled or failed biometric prompt
 * should be retryable, whereas genuinely missing credentials need a sign-in.
 */
export type CredentialEnvelopeResult =
  | { state: "ok"; credentials: CredentialEnvelopeData }
  | { state: "missing" }
  | { state: "denied" };

export async function saveLastEmail(email: string): Promise<void> {
  try {
    await storage.setItem(LAST_EMAIL_KEY, email.trim().toLowerCase());
  } catch {
    // Prefill is a convenience only.
  }
}

export async function loadLastEmail(): Promise<string | null> {
  try {
    return await storage.getItem(LAST_EMAIL_KEY);
  } catch {
    return null;
  }
}

export async function canStoreCredentialEnvelope(): Promise<boolean> {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return false;
  try {
    const status = await getBiometricStatus();
    return status.available;
  } catch {
    return false;
  }
}

/**
 * Persist a biometric-gated credential envelope. Returns false when the device
 * cannot support it (no enrolled biometrics, web, or a storage error), in which
 * case the caller should use the prefilled re-login fallback.
 */
export async function saveCredentialEnvelope(
  email: string,
  password: string,
): Promise<boolean> {
  if (!email || !password) return false;
  if (!(await canStoreCredentialEnvelope())) return false;

  const envelope: CredentialEnvelope = {
    v: ENVELOPE_VERSION,
    email: email.trim().toLowerCase(),
    password,
    savedAt: Date.now(),
  };

  try {
    await setStoredItem(ENVELOPE_KEY, JSON.stringify(envelope), {
      requireAuthentication: true,
      authenticationPrompt: AUTH_PROMPT,
    });
    unlockedEnvelope = { email: envelope.email, password };
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the credential envelope. The OS will show a biometric prompt.
 *
 * Returns `denied` when the prompt was cancelled, the device locked out, or the
 * Keychain/Keystore refused the read — callers must not treat that as "the
 * user's credentials are gone".
 */
export async function loadCredentialEnvelope(): Promise<CredentialEnvelopeResult> {
  if (unlockedEnvelope) return { state: "ok", credentials: unlockedEnvelope };
  if (Platform.OS !== "ios" && Platform.OS !== "android") return { state: "missing" };

  let raw: string | null;
  try {
    raw = await getStoredItem(ENVELOPE_KEY, {
      requireAuthentication: true,
      authenticationPrompt: AUTH_PROMPT,
    });
  } catch {
    return { state: "denied" };
  }
  if (!raw) return { state: "missing" };

  try {
    const parsed = JSON.parse(raw) as Partial<CredentialEnvelope>;
    if (
      parsed.v !== ENVELOPE_VERSION ||
      typeof parsed.email !== "string" ||
      typeof parsed.password !== "string" ||
      parsed.email.length === 0 ||
      parsed.password.length === 0
    ) {
      return { state: "missing" };
    }
    unlockedEnvelope = { email: parsed.email, password: parsed.password };
    return { state: "ok", credentials: unlockedEnvelope };
  } catch {
    return { state: "missing" };
  }
}

export async function clearCredentialEnvelope(): Promise<void> {
  unlockedEnvelope = null;
  try {
    await deleteStoredItem(ENVELOPE_KEY);
  } catch {
    // Nothing to clear.
  }
}
