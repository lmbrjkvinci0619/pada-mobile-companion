import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/**
 * Key/value storage that works on every platform.
 *
 * `expo-secure-store` has no web implementation (its web build exports an empty
 * object), so calling it in a browser throws `deleteValueWithKeyAsync is not a
 * function`. On web we fall back to `sessionStorage`, not `localStorage`:
 * access tokens and profile data must not survive a browser restart and should
 * not be a permanent XSS target. Native keeps the real Keychain / Keystore
 * backed store.
 */

export type SecureStoreItemOptions = Pick<
  SecureStore.SecureStoreOptions,
  "requireAuthentication" | "authenticationPrompt"
>;

const memoryFallback = new Map<string, string>();

function webStorage(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  try {
    const storage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

export async function getStoredItem(
  key: string,
  options?: SecureStoreItemOptions,
): Promise<string | null> {
  if (Platform.OS === "web") {
    // Never read a biometric-gated secret from web storage.
    if (options?.requireAuthentication) return null;
    const inMemory = memoryFallback.get(key);
    if (inMemory !== undefined) return inMemory;
    const storage = webStorage();
    if (!storage) return null;
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key, options);
}

export async function setStoredItem(
  key: string,
  value: string,
  options?: SecureStoreItemOptions,
): Promise<void> {
  if (Platform.OS === "web") {
    // Never persist a biometric-gated secret in web storage.
    if (options?.requireAuthentication) return;
    const storage = webStorage();
    memoryFallback.set(key, value);
    try {
      storage?.setItem(key, value);
    } catch {
      // Storage can be blocked (private mode); the in-memory copy still works.
    }
    return;
  }
  await SecureStore.setItemAsync(key, value, options);
}

export async function deleteStoredItem(key: string): Promise<void> {
  if (Platform.OS === "web") {
    memoryFallback.delete(key);
    try {
      webStorage()?.removeItem(key);
    } catch {
      // Ignore — the item is already gone from the in-memory copy.
    }
    return;
  }
  await SecureStore.deleteItemAsync(key);
}
