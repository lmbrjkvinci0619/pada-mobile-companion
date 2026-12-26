// Per-isolate runtime configuration derived from Worker env/secrets.
// Env values are deployment constants, so caching the derived config per
// request via configureRuntime(env) is safe; tests can call it with mocks.

import type { Env } from "../types.ts";

export interface RuntimeConfig {
  topscoreBaseUrl: string;
  topscoreOauthUrl: string;
  clientId: string;
  clientSecret: string;
  padaOrgUrl: string;
  expoAccessToken: string;
  notifySecret: string;
  serviceSecret: string;
  apiKeys: string[];
}

const DEFAULT_TOPSCORE_BASE_URL = "https://pada.usetopscore.com";
const DEFAULT_OAUTH_URL = "https://pada.usetopscore.com/api/oauth/server";
const DEFAULT_PADA_ORG_URL = "https://pada.org";

export function parseApiKeys(raw: string | undefined): string[] {
  const value = (raw ?? "").trim();
  if (!value) return [];
  if (value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
          .filter((entry) => entry.length > 0);
      }
    } catch {
      // Fall through to comma splitting.
    }
  }
  return value
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(/[,\n]/)
    .map((entry) => entry.trim().replace(/^["']|["']$/g, ""))
    .filter((entry) => entry.length > 0);
}

export function buildRuntimeConfig(env: Env): RuntimeConfig {
  const notifySecret = env.NOTIFY_FUNCTION_SECRET ?? "";
  return {
    topscoreBaseUrl: (env.TOPSCORE_BASE_URL ?? env.EXPO_PUBLIC_TOPSCORE_BASE_URL ?? DEFAULT_TOPSCORE_BASE_URL).replace(/\/+$/, ""),
    topscoreOauthUrl: env.TOPSCORE_OAUTH_URL ?? DEFAULT_OAUTH_URL,
    clientId: env.TOPSCORE_CLIENT_ID ?? "",
    clientSecret: env.TOPSCORE_CLIENT_SECRET ?? "",
    padaOrgUrl: (env.PADA_ORG_URL ?? DEFAULT_PADA_ORG_URL).replace(/\/+$/, ""),
    expoAccessToken: env.EXPO_ACCESS_TOKEN ?? "",
    notifySecret,
    // Service callers authenticate with SERVICE_SECRET; fall back to the notify
    // secret when a separate service secret is not configured.
    serviceSecret: env.SERVICE_SECRET ?? notifySecret,
    apiKeys: parseApiKeys(env.API_KEYS),
  };
}

let current: RuntimeConfig = buildRuntimeConfig({ DB: {} as Env["DB"] });

export function configureRuntime(env: Env): RuntimeConfig {
  current = buildRuntimeConfig(env);
  return current;
}

export function runtime(): RuntimeConfig {
  return current;
}

export function setRuntimeForTests(config: Partial<RuntimeConfig>): void {
  current = { ...current, ...config };
}
