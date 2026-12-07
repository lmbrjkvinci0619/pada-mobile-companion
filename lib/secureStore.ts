import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/**
 * Key/value storage that works on every platform.
 *
 * `expo-secure-store` has no web implementation (its web build exports an empty
 * object), so calling it in a browser throws `deleteValueWithKeyAsync is not a
 * function`. On web we fall back to `localStorage`; native keeps the real
 * Keychain / Keystore backed store.
 */

const memoryFallback = new Map<string, string>();

function webStorage(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

export async function getStoredItem(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    const storage = webStorage();
    if (!storage) return memoryFallback.get(key) ?? null;
    try {
      return storage.getItem(key);
    } catch {
      return memoryFallback.get(key) ?? null;
    }
  }
  return SecureStore.getItemAsync(key);
}

export async function setStoredItem(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    const storage = webStorage();
    memoryFallback.set(key, value);
    try {
      storage?.setItem(key, value);
    } catch {
      // Storage can be blocked (private mode); the in-memory copy still works.
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

export async function deleteStoredItem(key: string): Promise<void> {
  if (Platform.OS === "web") {
    const storage = webStorage();
    memoryFallback.delete(key);
    try {
      storage?.removeItem(key);
    } catch {
      // Ignore — the item is already gone from the in-memory copy.
    }
    return;
  }
  await SecureStore.deleteItemAsync(key);
}
