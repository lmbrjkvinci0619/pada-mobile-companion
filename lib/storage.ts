import Constants from "expo-constants";
import { NativeModules, TurboModuleRegistry } from "react-native";

/**
 * Key-value persistence used for the offline query cache, the local error
 * journal, last-used email, and read-announcement markers.
 *
 * AsyncStorage 2.x throws while resolving its native module when the running
 * binary does not link it (Expo Go on some builds). A top-level import would
 * crash the bundle, so the module is loaded through a guard and a memory store
 * keeps the app functional, losing persistence only, when it is unavailable.
 */
export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

type NativeStorage = Partial<KeyValueStorage>;

function logStorageDiagnostics(error: unknown): void {
  if (!__DEV__) return;
  try {
    const turbo = (name: string): boolean => {
      try {
        return Boolean(TurboModuleRegistry?.get(name));
      } catch {
        return false;
      }
    };
    const native = (name: string): boolean => Boolean(NativeModules?.[name]);
    console.warn("[storage] native AsyncStorage unavailable, using in-memory storage", {
      reason: error instanceof Error ? error.message : String(error),
      executionEnvironment: Constants.executionEnvironment,
      nativeAppVersion: Constants.nativeAppVersion,
      sdkVersion: Constants.expoConfig?.sdkVersion,
      modules: {
        RNCAsyncStorage: { turbo: turbo("RNCAsyncStorage"), native: native("RNCAsyncStorage") },
        RNAsyncStorage: { turbo: turbo("RNAsyncStorage"), native: native("RNAsyncStorage") },
        AsyncLocalStorage: { turbo: turbo("AsyncLocalStorage"), native: native("AsyncLocalStorage") },
        AsyncSQLiteDBStorage: { turbo: turbo("AsyncSQLiteDBStorage"), native: native("AsyncSQLiteDBStorage") },
      },
    });
  } catch {
    // Diagnostics must never block startup.
  }
}

function loadNativeStorage(): KeyValueStorage | null {
  try {
    const imported: unknown = require("@react-native-async-storage/async-storage");
    const candidate = ((imported as { default?: NativeStorage })?.default ??
      imported) as NativeStorage | null;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function" &&
      typeof candidate.removeItem === "function"
    ) {
      return candidate as KeyValueStorage;
    }
    logStorageDiagnostics(new Error("AsyncStorage module has no storage methods"));
  } catch (error) {
    logStorageDiagnostics(error);
  }
  return null;
}

function createMemoryStorage(): KeyValueStorage {
  const store = new Map<string, string>();
  return {
    async getItem(key) {
      return store.has(key) ? store.get(key)! : null;
    },
    async setItem(key, value) {
      store.set(key, value);
    },
    async removeItem(key) {
      store.delete(key);
    },
  };
}

export const storage: KeyValueStorage = loadNativeStorage() ?? createMemoryStorage();
