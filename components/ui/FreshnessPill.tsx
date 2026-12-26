import React from "react";
import { View } from "react-native";
import { formatDistanceToNowStrict } from "date-fns";
import { useOffline } from "@/hooks/useOffline";
import { Body } from "@/components/ui/Typography";

export interface FreshnessPillProps {
  /** `dataUpdatedAt` from the React Query result (ms epoch). */
  updatedAt?: number;
  isFetching?: boolean;
  isError?: boolean;
  /** Override the offline detection (defaults to NetInfo). */
  offline?: boolean;
  className?: string;
}

function ageLabel(updatedAt?: number): string | null {
  if (!updatedAt || updatedAt <= 0) return null;
  const ms = Date.now() - updatedAt;
  if (ms < 45_000) return null;
  try {
    return formatDistanceToNowStrict(new Date(updatedAt), { addSuffix: false });
  } catch {
    return null;
  }
}

/**
 * Small inline freshness indicator (plan §9 / §8.7): "updating…" while a
 * background refresh runs on cached data, or "Showing saved data · updated
 * 12 minutes ago" when offline / stale-serve after a failed refresh.
 */
export const FreshnessPill = React.memo(function FreshnessPill({
  updatedAt,
  isFetching = false,
  isError = false,
  offline,
  className,
}: FreshnessPillProps) {
  const net = useOffline();
  const isOffline = offline ?? net.isOffline;

  let label: string | null = null;
  if (isOffline || isError) {
    const age = ageLabel(updatedAt);
    label = age ? `Showing saved data · updated ${age} ago` : "Showing saved data";
  } else if (isFetching) {
    label = "updating…";
  }
  if (!label) return null;

  return (
    <View
      className={`flex-row items-center self-start px-2 py-1 border border-surface-border bg-surface-overlay ${className ?? ""}`}
      accessibilityRole="text"
    >
      <Body tone="secondary" className="text-[11px] tracking-wide">
        {label}
      </Body>
    </View>
  );
});
