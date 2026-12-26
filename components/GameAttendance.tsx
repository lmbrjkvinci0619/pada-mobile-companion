import React, { useState, useMemo } from "react";
import { View, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useGameAppearances, useTeamRoster } from "@/hooks/useApi";
import { useColors } from "@/lib/tokens";
import { Body, EyebrowTight } from "@/components/ui";
import { Avatar } from "@/components/ui/Avatar";
import { FreshnessPill } from "@/components/ui/FreshnessPill";
import { Skeleton } from "@/components/ui/Skeleton";
import { memberDisplayName } from "@/lib/roster";
import type { Event, TeamMember } from "@/types";

type StatusKey = "attending" | "maybe" | "declined";

const STATUS_META: Array<{ key: StatusKey; label: string; colorKey: "success" | "warning" | "danger" }> = [
  { key: "attending", label: "going", colorKey: "success" },
  { key: "maybe", label: "maybe", colorKey: "warning" },
  { key: "declined", label: "out", colorKey: "danger" },
];

function shortName(member: TeamMember): string {
  const first = member.firstName?.trim() ?? "";
  const lastInitial = member.lastName?.trim().charAt(0).toUpperCase();
  if (first && lastInitial) return `${first} ${lastInitial}.`;
  return first || memberDisplayName(member);
}

/**
 * Per-game attendance for the user's team.
 *
 * Collapsed, no attendance request is made (plan §6.7). Tapping expands the
 * panel and fetches fresh attendance (`staleTime: 0`, `refetchOnMount:
 * "always"`, short `gcTime`); a cached copy may render immediately while the
 * fresh request is in flight ("updating…"). Player chips are scoped to the
 * user's team roster so opponent signups never leak in.
 *
 * Either pass `roster` (the caller already fetched one) or `teamId`, in which
 * case the roster for this game's own event is fetched on demand.
 */
export function GameAttendance({
  game,
  roster: rosterProp,
  teamId,
  className,
}: {
  game: Event;
  roster?: TeamMember[];
  /** Required when `roster` is not provided. */
  teamId?: string;
  className?: string;
}) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);

  const { data: fetchedRoster, isLoading: rosterLoading } = useTeamRoster(
    teamId ?? "",
    { eventId: game.eventId },
    { enabled: rosterProp === undefined && !!teamId && !!game.eventId },
  );
  const roster = rosterProp ?? fetchedRoster ?? [];

  // Attendance is only requested once the panel is expanded.
  const {
    data: appearances = [],
    isLoading: appearancesLoading,
    isFetching: appearancesFetching,
    isError: appearancesError,
    dataUpdatedAt,
  } = useGameAppearances(game.id, { enabled: expanded });
  const hasCachedAppearances = appearances.length > 0 || dataUpdatedAt > 0;

  const rosterByPerson = useMemo(
    () => new Map(roster.map((m) => [m.personId, m])),
    [roster],
  );

  const groups = useMemo(() => {
    const grouped: Record<StatusKey, TeamMember[]> = { attending: [], maybe: [], declined: [] };
    for (const appearance of appearances) {
      const member = rosterByPerson.get(appearance.personId);
      if (!member) continue;
      grouped[appearance.status].push(member);
    }
    for (const list of Object.values(grouped)) {
      list.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    }
    return grouped;
  }, [appearances, rosterByPerson]);

  const totals = STATUS_META.map(({ key, label, colorKey }) => ({
    key,
    label,
    colorKey,
    count: groups[key].length,
  }));
  const total = totals.reduce((sum, t) => sum + t.count, 0);

  if (roster.length === 0) {
    if (rosterLoading) {
      return (
        <View className={className ?? "mt-2 pt-2 border-t border-surface-border"}>
          <EyebrowTight tone="muted">attendance…</EyebrowTight>
        </View>
      );
    }
    return null;
  }

  const outerClass = className ?? "mt-2 pt-2 border-t border-surface-border";

  return (
    <View className={outerClass}>
      <TouchableOpacity
        onPress={() => setExpanded((prev) => !prev)}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={
          expanded
            ? "Hide attendance list"
            : `Show attendance and roster${roster.length ? ` for ${roster.length} players` : ""}`
        }
        className="flex-row items-center gap-3"
      >
        <Ionicons
          name={expanded ? "chevron-down" : "chevron-forward"}
          size={14}
          color={colors.txtSecondary}
        />
        {expanded ? (
          totals.map(({ key, label, colorKey, count }) => (
            <View key={key} className="flex-row items-center gap-1">
              <View
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: colors[colorKey] }}
              />
              <Body tone="secondary" className="text-xs tabular-nums">
                {count} {label}
              </Body>
            </View>
          ))
        ) : (
          <Body tone="secondary" className="text-xs">
            attendance &amp; roster
          </Body>
        )}
        <View className="flex-1" />
        <EyebrowTight tone="secondary">{expanded ? "hide" : "show"}</EyebrowTight>
      </TouchableOpacity>

      {expanded && (
        <View className="mt-2 gap-2">
          {appearancesLoading && !hasCachedAppearances ? (
            <View className="gap-2">
              <Skeleton height={14} width="40%" />
              <Skeleton height={28} width="80%" radius={14} />
              <Skeleton height={28} width="60%" radius={14} />
            </View>
          ) : appearancesError && !hasCachedAppearances ? (
            <Body tone="muted" className="text-xs">
              Attendance could not be loaded. Close and reopen to try again.
            </Body>
          ) : (
            <>
              <FreshnessPill
                updatedAt={dataUpdatedAt}
                isFetching={appearancesFetching}
                isError={appearancesError}
              />
              {STATUS_META.map(({ key, label, colorKey }) => {
                const members = groups[key];
                if (members.length === 0) return null;
                return (
                  <View key={key}>
                    <EyebrowTight tone="muted" className="mb-1" style={{ color: colors[colorKey] }}>
                      {label} · {members.length}
                    </EyebrowTight>
                    <View className="flex-row flex-wrap gap-2">
                      {members.map((member) => (
                        <View
                          key={member.personId}
                          className="flex-row items-center gap-1.5 border border-surface-border bg-surface-raised rounded-full pl-1 pr-2 py-1"
                        >
                          <Avatar uri={member.avatarUrl} name={memberDisplayName(member)} size="xs" border={false} />
                          <Body tone="secondary" className="text-xs">
                            {shortName(member)}
                          </Body>
                        </View>
                      ))}
                    </View>
                  </View>
                );
              })}
              {total === 0 && (
                <Body tone="muted" className="text-xs">
                  Nobody has signed up yet.
                </Body>
              )}
            </>
          )}
        </View>
      )}
    </View>
  );
}
