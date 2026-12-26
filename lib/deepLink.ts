import { Linking } from "react-native";
import { useSyncExternalStore } from "react";
import * as Notifications from "expo-notifications";
import {
  isValidNotificationId,
  routeFromNotificationData,
} from "@/lib/notificationRoutes";

/**
 * Cold-start deep-link detection (plan §8.6).
 *
 * When the app is launched from a push notification or a URL that targets a
 * specific screen (`/games/[id]`, `/events/[id]`, `/announcements/[id]`,
 * `/teams/[id]`), Home bootstrap must not fire: only the target's data and
 * identity are loaded. This module resolves the initial launch target once,
 * exposes a reactive snapshot for hooks (`useHomeBootstrap`), and lets the
 * shell prefetch the target query in parallel with auth restore.
 */

export type DeepLinkTargetType = "game" | "event" | "announcement" | "team";

export interface DeepLinkTarget {
  target: DeepLinkTargetType;
  id: string;
  href: string;
}

const SEGMENT_TO_TARGET: Record<string, DeepLinkTargetType> = {
  games: "game",
  events: "event",
  announcements: "announcement",
  teams: "team",
};

const TARGET_TO_SEGMENT: Record<DeepLinkTargetType, string> = {
  game: "games",
  event: "events",
  announcement: "announcements",
  team: "teams",
};

export function buildDeepLinkTarget(
  target: DeepLinkTargetType,
  id: unknown,
): DeepLinkTarget | null {
  if (!isValidNotificationId(id)) return null;
  return {
    target,
    id,
    href: `/${TARGET_TO_SEGMENT[target]}/${encodeURIComponent(id)}`,
  };
}

/**
 * Parses a deep-link URL (`padahub://games/123`, `exp://host/--/games/123`,
 * `https://host/games/123`, or a plain path) into a target.
 */
export function parseDeepLinkUrl(url: string | null | undefined): DeepLinkTarget | null {
  if (!url) return null;
  let path = url;
  try {
    const parsed = new URL(url);
    path = parsed.pathname;
    // Expo Go / dev-client URLs put the app route after "/--/".
    const marker = path.indexOf("/--/");
    if (marker >= 0) {
      path = path.slice(marker + 3);
    } else if (parsed.protocol === "padahub:" && parsed.hostname) {
      // Custom scheme: the route prefix lives in the host ("games" in
      // padahub://games/123) and the id in the path.
      path = `/${parsed.hostname}${path === "/" ? "" : path}`;
    }
  } catch {
    // Not an absolute URL: treat the raw value as a path.
  }
  const clean = path.split(/[?#]/)[0];
  const segments = clean.split("/").filter(Boolean);
  for (let i = 0; i < segments.length - 1; i++) {
    const target = SEGMENT_TO_TARGET[segments[i].toLowerCase()];
    if (!target) continue;
    // `teams/[id]` is the detail screen; the tab is `/teams` (no id segment
    // match), so this only matches `/teams/<id>`.
    const resolved = buildDeepLinkTarget(target, segments[i + 1]);
    if (resolved) return resolved;
  }
  return null;
}

export function deepLinkFromNotificationData(
  data: Record<string, unknown> | undefined,
): DeepLinkTarget | null {
  if (!data) return null;
  const route = routeFromNotificationData(data);
  if (route.target === "none" || !route.href) return null;
  if (route.target === "game") return buildDeepLinkTarget("game", data.gameId);
  if (route.target === "event") return buildDeepLinkTarget("event", data.eventId);
  if (route.target === "announcement") return buildDeepLinkTarget("announcement", data.announcementId);
  return null;
}

export interface ColdStartDeepLinkSnapshot {
  /** Detection has finished (regardless of whether a target was found). */
  ready: boolean;
  target: DeepLinkTarget | null;
}

const PENDING_SNAPSHOT: ColdStartDeepLinkSnapshot = { ready: false, target: null };
const NO_TARGET_SNAPSHOT: ColdStartDeepLinkSnapshot = { ready: true, target: null };

let snapshot: ColdStartDeepLinkSnapshot = PENDING_SNAPSHOT;
let resolvePromise: Promise<DeepLinkTarget | null> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

async function detectColdStartTarget(): Promise<DeepLinkTarget | null> {
  const [urlResult, notificationResult] = await Promise.allSettled([
    Linking.getInitialURL(),
    Notifications.getLastNotificationResponseAsync(),
  ]);

  let target: DeepLinkTarget | null = null;
  if (notificationResult.status === "fulfilled" && notificationResult.value) {
    const data = notificationResult.value.notification?.request?.content?.data as
      | Record<string, unknown>
      | undefined;
    target = deepLinkFromNotificationData(data);
  }
  if (!target && urlResult.status === "fulfilled") {
    target = parseDeepLinkUrl(urlResult.value);
  }
  return target;
}

/**
 * Resolves the initial launch target exactly once. Safe to call from multiple
 * places; later calls return the same promise.
 */
export function resolveColdStartDeepLink(): Promise<DeepLinkTarget | null> {
  if (resolvePromise) return resolvePromise;
  resolvePromise = detectColdStartTarget()
    .then((target) => {
      snapshot = target ? { ready: true, target } : NO_TARGET_SNAPSHOT;
      emit();
      return target;
    })
    .catch(() => {
      snapshot = NO_TARGET_SNAPSHOT;
      emit();
      return null;
    });
  return resolvePromise;
}

export function getColdStartDeepLinkSnapshot(): ColdStartDeepLinkSnapshot {
  return snapshot;
}

export function subscribeColdStartDeepLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reactive snapshot of the cold-start deep-link detection. */
export function useColdStartDeepLink(): ColdStartDeepLinkSnapshot {
  return useSyncExternalStore(
    subscribeColdStartDeepLink,
    getColdStartDeepLinkSnapshot,
    () => NO_TARGET_SNAPSHOT,
  );
}

/**
 * True while detection is pending or a deep-link target was found — i.e. Home
 * bootstrap must not start. Once detection settles with no target, this turns
 * false and Home loads normally.
 */
export function shouldSkipHomeBootstrap(state: ColdStartDeepLinkSnapshot): boolean {
  return !state.ready || state.target !== null;
}

/** Test-only reset. */
export function resetColdStartDeepLinkForTests(): void {
  snapshot = PENDING_SNAPSHOT;
  resolvePromise = null;
  listeners.clear();
}
