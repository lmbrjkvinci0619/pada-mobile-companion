import { storage } from "@/lib/storage";
import type { TeamRole } from "@/types";

/**
 * Per-user capabilities / team-role cache (plan §6.9).
 *
 * Stored in AsyncStorage (non-secret, cleared on logout/user switch). The
 * client applies it immediately on cold start and only asks the server again
 * when the snapshot is older than the TTL, at login, or on foreground after
 * the TTL elapsed.
 */

export interface CapabilitySnapshot {
  isOrgAdmin: boolean;
  isCoordinator: boolean;
  canEditSite: boolean;
  teamRoles: Record<string, TeamRole>;
  syncedAt: number;
}

export const CAPABILITY_TTL_MS = 12 * 60 * 60 * 1000;
const KEY_PREFIX = "padahub_capabilities_";

export function isCapabilityFresh(snapshot: CapabilitySnapshot | null | undefined, now: number = Date.now()): boolean {
  if (!snapshot || typeof snapshot.syncedAt !== "number") return false;
  return now - snapshot.syncedAt < CAPABILITY_TTL_MS;
}

export async function loadCapabilitySnapshot(userId: string | undefined | null): Promise<CapabilitySnapshot | null> {
  if (!userId) return null;
  try {
    const raw = await storage.getItem(`${KEY_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CapabilitySnapshot>;
    if (typeof parsed.syncedAt !== "number") return null;
    return {
      isOrgAdmin: parsed.isOrgAdmin === true,
      isCoordinator: parsed.isCoordinator === true,
      canEditSite: parsed.canEditSite === true,
      teamRoles: parsed.teamRoles && typeof parsed.teamRoles === "object" ? (parsed.teamRoles as Record<string, TeamRole>) : {},
      syncedAt: parsed.syncedAt,
    };
  } catch {
    return null;
  }
}

export async function saveCapabilitySnapshot(userId: string, snapshot: CapabilitySnapshot): Promise<void> {
  try {
    await storage.setItem(`${KEY_PREFIX}${userId}`, JSON.stringify(snapshot));
  } catch {
    // Cache writes are best effort.
  }
}

export async function clearCapabilitySnapshot(userId?: string | null): Promise<void> {
  if (!userId) return;
  try {
    await storage.removeItem(`${KEY_PREFIX}${userId}`);
  } catch {
    // Nothing to clear.
  }
}
