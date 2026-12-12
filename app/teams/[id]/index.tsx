import React, { useState, useMemo } from "react";
import { View, TouchableOpacity, FlatList } from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useTeam, useTeamGames, useEventFields, useTeamRoster, useTeamCaptains, useUserTeamIds } from "@/hooks/useApi";
import { getGameScoreDisplay } from "@/lib/gameScore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useColors } from "@/lib/tokens";
import { useMarkInteractive } from "@/lib/observability";
import { memberDisplayName, rosterGender } from "@/lib/roster";
import { fieldMapFor, type FieldMap } from "@/lib/fields";
import {
  resolveGameLocation,
  formatLocationAddress,
  hasAddressDetails,
  openGoogleMapsDirections,
} from "@/lib/maps";
import type { TeamMember, Event } from "@/types";
import { Avatar } from "@/components/ui/Avatar";
import { RemoteImage } from "@/components/ui/RemoteImage";
import { GameAttendance } from "@/components/GameAttendance";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Pivot, PivotContent } from "@/components/ui/Pivot";
import { Score, Eyebrow, EyebrowTight, Body, TileTitle, Subtitle } from "@/components/ui";
import { formatApiDate } from "@/lib/dateUtils";
import { RefreshControl } from "react-native";

type TeamTab = "roster" | "schedule";

type RosterRow =
  | { kind: "section"; key: string; title: string; count: number }
  | { kind: "row"; key: string; members: TeamMember[] };

function FieldMapDisclosure({ fieldMap }: { fieldMap: FieldMap }) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="mb-3 border border-surface-border">
      <TouchableOpacity
        onPress={(e) => {
          e.stopPropagation();
          setExpanded((prev) => !prev);
        }}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={expanded ? "Hide field map" : `Show field map: ${fieldMap.label}`}
        className="flex-row items-center gap-2 px-3 py-2"
      >
        <Ionicons
          name={expanded ? "chevron-down" : "chevron-forward"}
          size={14}
          color={colors.txtSecondary}
        />
        <EyebrowTight tone="secondary">field map</EyebrowTight>
        <View className="flex-1" />
        <EyebrowTight tone="muted">{fieldMap.label}</EyebrowTight>
      </TouchableOpacity>
      {expanded && (
        <RemoteImage
          uri={fieldMap.imageUrl}
          style={{ width: "100%", height: 220 }}
          contentFit="contain"
          fallbackIcon="map-outline"
          fallbackIconSize={36}
          accessibilityLabel={fieldMap.label}
        />
      )}
    </View>
  );
}

export default function TeamDetailScreen() {
  useAuthRedirect();
  const colors = useColors();
  const { id, tab } = useLocalSearchParams<{ id: string; tab?: string }>();
  const { data: team, isLoading: teamLoading, refetch: refetchTeam } = useTeam(id);
  useMarkInteractive(!teamLoading);
  const { data: games = [], refetch: refetchGames } = useTeamGames(id);

  const eventId = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = games
      .filter(
        (g) =>
          (g.status === "scheduled" || g.status === "in_progress") &&
          g.startDate &&
          g.startDate.slice(0, 10) >= today,
      )
      .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""));
    return upcoming[0]?.eventId ?? games.find((g) => g.eventId)?.eventId;
  }, [games]);
  const { data: eventFields = [] } = useEventFields(eventId);
  const {
    data: roster = [],
    isLoading: rosterLoading,
    refetch: refetchRoster,
  } = useTeamRoster(id, { eventId });
  const { data: captains = [] } = useTeamCaptains(id, eventId);
  const userTeamIds = useUserTeamIds();
  const effectiveTeamIds = useMemo(() => {
    const next = new Set(userTeamIds);
    if (id) next.add(id);
    return next;
  }, [userTeamIds, id]);

  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<TeamTab>(
    tab === "schedule" ? "schedule" : "roster",
  );

  const upcomingEvents = useMemo(
    () =>
      games
        .filter((g) => (g.status === "scheduled" || g.status === "in_progress") && g.startDate)
        .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? "")),
    [games],
  );

  const captainIds = useMemo(() => new Set(captains.map((c) => c.personId)), [captains]);

  const rosterRows = useMemo<RosterRow[]>(() => {
    const rows: RosterRow[] = [];

    const pushSection = (title: string, members: TeamMember[]) => {
      if (members.length === 0) return;
      rows.push({
        kind: "section",
        key: `section-${title}`,
        title,
        count: members.length,
      });
      for (let i = 0; i < members.length; i += 4) {
        rows.push({
          kind: "row",
          key: `row-${title}-${i}`,
          members: members.slice(i, i + 4),
        });
      }
    };

    pushSection("captains", captains);

    const others = roster.filter((m) => !captainIds.has(m.personId));
    pushSection(
      "women",
      others.filter((m) => rosterGender(m) === "women"),
    );
    pushSection(
      "men",
      others.filter((m) => rosterGender(m) === "men"),
    );
    pushSection(
      "others",
      others.filter((m) => rosterGender(m) === "other"),
    );

    return rows;
  }, [roster, captains, captainIds]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refetchTeam(), refetchGames(), refetchRoster()]);
    setRefreshing(false);
  };

  if (teamLoading) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="team" back={() => router.back()} />
        <LoaderBar visible />
      </SafeAreaView>
    );
  }

  if (!team) {
    return (
      <SafeAreaView className="flex-1 bg-bg items-center justify-center">
        <Body tone="muted">Team not found</Body>
        <TouchableOpacity
          onPress={() => refetchTeam()}
          className="mt-4 px-5 py-3 bg-primary"
          accessibilityRole="button"
          accessibilityLabel="retry loading team"
        >
          <Body tone="inverse">try again</Body>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const recordText = team.wins !== undefined
    ? `${team.wins}W - ${team.losses}L${team.ties ? ` - ${team.ties}T` : ""}`
    : "";

  const eventName = games.find((g) => g.eventName)?.eventName;
  const nextEvent = upcomingEvents[0];

  const handleOpenMaps = (ev: Event) => {
    const resolved = resolveGameLocation(ev, eventFields);
    openGoogleMapsDirections(resolved, ev.fieldName);
  };

  const renderMemberTile = (member: TeamMember) => {
    const displayName = memberDisplayName(member);
    return (
      <View key={member.personId} style={{ width: "25%" }} className="p-1">
        <View className="bg-surface-raised border border-surface-border p-2 items-center">
          <Avatar
            name={displayName}
            uri={member.avatarUrl}
            size="sm"
            border={false}
          />
          <Subtitle
            tone="primary"
            className="text-[11px] leading-[14px] text-center mt-1.5"
            numberOfLines={2}
          >
            {displayName}
          </Subtitle>
          {member.jerseyNumber != null && (
            <EyebrowTight tone="secondary" className="mt-0.5">
              #{member.jerseyNumber}
            </EyebrowTight>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title={team.name}
        back={() => router.back()}
        left={
          team.logoUrl ? (
            <RemoteImage
              uri={team.logoUrl}
              style={{ width: 40, height: 40 }}
              contentFit="contain"
              fallbackIcon="shield-outline"
              accessibilityLabel={team.name}
            />
          ) : (
            <Avatar name={team.name} size="md" border={false} />
          )
        }
        subtitle={eventName ?? team.division ?? team.season}
        right={
          recordText ? (
            <Badge label={recordText} variant="primary" />
          ) : team.season ? (
            <Badge label={team.season} variant="primary" />
          ) : undefined
        }
      />

      {nextEvent && (
        <TouchableOpacity
          className="mx-5 mt-3 mb-3 p-4 flex-row items-center gap-4"
          style={{ backgroundColor: colors.danger }}
          onPress={() => router.push(`/games/${nextEvent.id}`)}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={`${nextEvent.status === "in_progress" ? "live now" : "next match"} vs ${nextEvent.opponentName || "TBD"}`}
        >
          <View className="w-12 h-12 items-center justify-center" style={{ backgroundColor: colors.surfaceRaised }}>
            <Ionicons name="flash" size={24} color={colors.danger} />
          </View>
          <View className="flex-1">
            <Eyebrow style={{ color: colors.txtInverse }} className="text-[10px] tracking-[0.2em]">
              {nextEvent.status === "in_progress" ? "live now" : "next match"}
            </Eyebrow>
            <TileTitle style={{ color: colors.txtInverse }} className="mt-0.5" numberOfLines={1}>
              vs {nextEvent.opponentName || "TBD"}
            </TileTitle>
            {nextEvent.score && (
              <EyebrowTight style={{ color: colors.txtInverse }} className="mt-0.5">
                live: {nextEvent.score.homeScore} – {nextEvent.score.awayScore}
              </EyebrowTight>
            )}
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.txtInverse} />
        </TouchableOpacity>
      )}

      <Pivot
        items={[
          { key: "roster", label: "roster" },
          { key: "schedule", label: "schedule" },
        ]}
        value={activeTab}
        onChange={(k) => setActiveTab(k)}
      />

      <PivotContent>
        {activeTab === "roster" ? (
          <FlatList
            className="flex-1"
            contentContainerClassName="px-5 py-4"
            data={rosterRows}
            keyExtractor={(item) => item.key}
            ListEmptyComponent={
              rosterLoading ? (
                <Body tone="muted" className="text-center mt-8">
                  Loading roster…
                </Body>
              ) : (
                <Body tone="muted" className="text-center mt-8">
                  Roster details are only available to team members. Open the roster on PADA.org to see it.
                </Body>
              )
            }
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
            }
            renderItem={({ item }) => {
              if (item.kind === "section") {
                return (
                  <View className="mt-2 mb-2">
                    <SectionLabel>{item.title}</SectionLabel>
                  </View>
                );
              }
              return (
                <View className="flex-row -mx-1 mb-1">
                  {item.members.map(renderMemberTile)}
                </View>
              );
            }}
          />
        ) : (
          <FlatList
            className="flex-1"
            contentContainerClassName="px-5 py-4"
            data={games}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={
              <Body tone="muted" className="text-center mt-8">
                No games scheduled for this team yet.
              </Body>
            }
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
            }
            renderItem={({ item }) => {
              const ev = item as Event;
              const resolvedLoc = resolveGameLocation(ev, eventFields);
              const fieldLabel = ev.fieldName ?? resolvedLoc?.name;
              const fieldAddress = formatLocationAddress(resolvedLoc);
              const canOpenMaps = !!(
                hasAddressDetails(resolvedLoc) ||
                fieldAddress ||
                fieldLabel
              );
              const fieldMap = fieldMapFor(fieldLabel);
              return (
                <TouchableOpacity
                  className="mb-3"
                  onPress={() => router.push(`/games/${ev.id}`)}
                  activeOpacity={0.85}
                >
                  <Card variant="raised">
                    <View className="p-4">
                      <View className="flex-row justify-between items-center mb-2">
                        <Badge label={formatApiDate(ev.startDate, "MMM d", "TBD")} variant="ghost" />
                        <EyebrowTight tone="secondary">
                          {formatApiDate(ev.startDate, "h:mm a")}
                        </EyebrowTight>
                      </View>
                      <TileTitle tone="primary" className="mb-2" numberOfLines={1}>
                        vs {ev.opponentName || "TBD"}
                      </TileTitle>

                      {(fieldLabel || fieldAddress) && (
                        <View className="flex-row items-center justify-between gap-2 mb-3">
                          <View className="flex-row items-center gap-1.5 flex-1">
                            <Ionicons name="location-outline" size={14} color={colors.txtSecondary} />
                            <Subtitle tone="secondary" className="flex-1" numberOfLines={1}>
                              {[fieldLabel, fieldAddress].filter(Boolean).join(" · ")}
                            </Subtitle>
                          </View>
                          {canOpenMaps && (
                            <TouchableOpacity
                              onPress={(e) => {
                                e.stopPropagation();
                                handleOpenMaps(ev);
                              }}
                              activeOpacity={0.75}
                              className="flex-row items-center gap-1 px-2.5 py-1 border border-surface-border bg-surface"
                              accessibilityRole="link"
                              accessibilityLabel={`Open ${fieldLabel ?? "field"} in Google Maps`}
                            >
                              <Ionicons name="navigate-outline" size={12} color={colors.primary} />
                              <EyebrowTight tone="primaryAccent">Maps</EyebrowTight>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}

                      {fieldMap && <FieldMapDisclosure fieldMap={fieldMap} />}

                      {ev.score && (() => {
                        const { isHomeUserTeam, isAwayUserTeam, homeScoreTone, awayScoreTone } =
                          getGameScoreDisplay(ev, effectiveTeamIds);
                        const homeColor =
                          homeScoreTone === "success"
                            ? colors.success
                            : homeScoreTone === "danger"
                              ? colors.danger
                              : colors.txtPrimary;
                        const awayColor =
                          awayScoreTone === "success"
                            ? colors.success
                            : awayScoreTone === "danger"
                              ? colors.danger
                              : colors.txtPrimary;
                        return (
                          <View
                            className="border border-surface-border p-3 flex-row justify-between items-center"
                            style={{ backgroundColor: colors.surfaceOverlay }}
                          >
                            <TileTitle
                              tone={isHomeUserTeam ? "primaryAccent" : "primary"}
                              className="flex-1 text-sm"
                              numberOfLines={1}
                              style={isHomeUserTeam ? { color: colors.primary } : undefined}
                            >
                              {ev.score.homeTeamName || "Home"}
                            </TileTitle>
                            <View className="flex-row items-center gap-3">
                              <Score tone={homeScoreTone} size="sm" style={{ color: homeColor }}>
                                {ev.score.homeScore}
                              </Score>
                              <Body tone="muted">—</Body>
                              <Score tone={awayScoreTone} size="sm" style={{ color: awayColor }}>
                                {ev.score.awayScore}
                              </Score>
                            </View>
                            <TileTitle
                              tone={isAwayUserTeam ? "primaryAccent" : "secondary"}
                              className="flex-1 text-xs text-right"
                              numberOfLines={1}
                              style={isAwayUserTeam ? { color: colors.primary } : undefined}
                            >
                              {ev.score.awayTeamName || "Away"}
                            </TileTitle>
                          </View>
                        );
                      })()}
                      <GameAttendance game={ev} teamId={id} />
                    </View>
                  </Card>
                </TouchableOpacity>
              );
            }}
          />
        )}
      </PivotContent>
    </SafeAreaView>
  );
}
