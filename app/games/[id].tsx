import React, { useCallback, useMemo, useState } from "react";
import { View, RefreshControl, TouchableOpacity } from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { formatApiDate } from "@/lib/dateUtils";
import { useGameById, useEvent, useEventFields, useTeamRoster, useUserTeamIds, useTeam, useMyTeamRole } from "@/hooks/useApi";
import { useScreenPerf } from "@/hooks/useScreenPerf";
import { getGameScoreDisplay, type ScoreTone } from "@/lib/gameScore";
import { canUserReportTeamScores } from "@/services/topscore";
import { withTeamRole } from "@/lib/roles";
import { useAuthStore } from "@/store/authStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useColors } from "@/lib/tokens";
import { fieldMapFor } from "@/lib/fields";
import { queryKeys } from "@/lib/queryKeys";
import { refreshStale } from "@/lib/refresh";
import {
  resolveGameLocation,
  formatLocationAddress,
  hasAddressDetails,
  openGoogleMapsDirections,
} from "@/lib/maps";
import { GameAttendance } from "@/components/GameAttendance";
import type { Event, TeamMember } from "@/types";
import { Card } from "@/components/ui/Card";
import { Avatar } from "@/components/ui/Avatar";
import { RemoteImage } from "@/components/ui/RemoteImage";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { DeferredScrollView, LazySection } from "@/components/ui/LazySection";
import { FreshnessPill } from "@/components/ui/FreshnessPill";
import { Skeleton } from "@/components/ui/Skeleton";
import { Title, Eyebrow, Body, EyebrowTight, Subtitle, Score, TileTitle } from "@/components/ui";
import { EXTERNAL_URLS, openInApp } from "@/lib/urlUtils";
import { useMarkInteractive } from "@/lib/observability";

function ScoreRow({
  name,
  score,
  logoUrl,
  isUserTeam,
  scoreTone = "primary",
}: {
  name: string;
  score: number;
  logoUrl?: string;
  isUserTeam?: boolean;
  scoreTone?: ScoreTone;
}) {
  const colors = useColors();
  const scoreColor =
    scoreTone === "success" ? colors.success : scoreTone === "danger" ? colors.danger : colors.txtPrimary;
  return (
    <View className="flex-row items-center gap-3">
      <Avatar uri={logoUrl} name={name || "TBD"} size="sm" border={false} />
      <TileTitle
        tone={isUserTeam ? "primaryAccent" : "primary"}
        className="flex-1"
        numberOfLines={1}
        style={isUserTeam ? { color: colors.primary } : undefined}
      >
        {name || "TBD"}
      </TileTitle>
      <Score tone={scoreTone} style={{ color: scoreColor }}>
        {score}
      </Score>
    </View>
  );
}

/**
 * Attendance + roster for the viewer's team(s) only (plan §6.7 / §8.3).
 *
 * Mounted lazily below the fold: rosters are requested only once this section
 * scrolls into view, and never for the opponent's team (opponent names come
 * from the game payload). Attendance itself is fetched only on expand.
 */
function GameAttendanceSection({
  game,
  isHomeUserTeam,
  isAwayUserTeam,
}: {
  game: Event;
  isHomeUserTeam: boolean;
  isAwayUserTeam: boolean;
}) {
  const eventId = game.eventId;
  const { data: homeRoster = [], isLoading: homeLoading } = useTeamRoster(
    game.teamId ?? "",
    { eventId },
    { enabled: isHomeUserTeam && !!game.teamId && !!eventId },
  );
  const { data: awayRoster = [], isLoading: awayLoading } = useTeamRoster(
    game.opponentId ?? "",
    { eventId },
    { enabled: isAwayUserTeam && !!game.opponentId && !!eventId },
  );

  const attendanceRoster = useMemo(() => {
    const list: TeamMember[] = [];
    if (isHomeUserTeam) list.push(...homeRoster);
    if (isAwayUserTeam) list.push(...awayRoster);
    return list;
  }, [homeRoster, awayRoster, isHomeUserTeam, isAwayUserTeam]);

  if (attendanceRoster.length === 0) {
    if ((isHomeUserTeam && homeLoading) || (isAwayUserTeam && awayLoading)) {
      return (
        <View className="mt-4">
          <Skeleton height={16} width="30%" />
          <View className="mt-2">
            <Skeleton height={56} radius={6} />
          </View>
        </View>
      );
    }
    return null;
  }

  return (
    <View className="mt-4">
      <SectionLabel>attendance</SectionLabel>
      <Card>
        <Card.Content>
          <GameAttendance game={game} roster={attendanceRoster} className="mt-0" />
        </Card.Content>
      </Card>
    </View>
  );
}

export default function GameDetailScreen() {
  useAuthRedirect();
  const colors = useColors();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const {
    data: game,
    isLoading,
    isFetching,
    isStale,
    isError,
    dataUpdatedAt,
  } = useGameById(id);
  const [refreshing, setRefreshing] = useState(false);
  const [isMapExpanded, setIsMapExpanded] = useState(false);

  // Critical path: `game` only. Everything below starts once the game resolves
  // (or is read from the shared teams cache) and never blocks the header.
  const { data: event } = useEvent(game?.eventId ?? "");
  const { data: eventFields = [] } = useEventFields(game?.eventId);
  const userTeamIds = useUserTeamIds(!!game);

  const isHomeUserTeam = !!(game?.teamId && userTeamIds.has(game.teamId));
  const isAwayUserTeam = !!(game?.opponentId && userTeamIds.has(game.opponentId));

  const { user } = useAuthStore();
  // Roles live in the per-user capability snapshot (cached). Team details for
  // score-report permission are fetched only for teams the viewer can report
  // for, in parallel after the game resolves.
  const homeTeamRole = useMyTeamRole(game?.teamId, !!game);
  const awayTeamRole = useMyTeamRole(game?.opponentId, !!game);
  const canConsiderHome = isHomeUserTeam || !!homeTeamRole;
  const canConsiderAway = isAwayUserTeam || !!awayTeamRole;
  const { data: homeTeam } = useTeam(game?.teamId ?? "", {
    enabled: !!game && !!game.teamId && canConsiderHome,
  });
  const { data: awayTeam } = useTeam(game?.opponentId ?? "", {
    enabled: !!game && !!game.opponentId && canConsiderAway,
  });
  const canReportScore =
    !!game &&
    game.status !== "cancelled" &&
    (canUserReportTeamScores(homeTeam ? withTeamRole(homeTeam, homeTeamRole) : undefined, user) ||
      canUserReportTeamScores(awayTeam ? withTeamRole(awayTeam, awayTeamRole) : undefined, user));

  const onRefresh = useCallback(async () => {
    if (!id) return;
    setRefreshing(true);
    try {
      const prefixes: Array<readonly unknown[]> = [queryKeys.games.byId(id), queryKeys.games.appearances(id)];
      if (game?.eventId) {
        prefixes.push(
          queryKeys.events.byId(game.eventId),
          ["events", game.eventId, "fields"],
          ["games", "event", game.eventId],
        );
      }
      await refreshStale(queryClient, prefixes, { surface: "game" });
    } finally {
      setRefreshing(false);
    }
  }, [queryClient, id, game?.eventId]);

  useMarkInteractive(!isLoading);
  useScreenPerf("/games/[id]", {
    hasCache: !!game || !isLoading,
    isFresh: !!game && !isFetching && !isStale,
    interactive: !isLoading,
  });

  if (isLoading && !game) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="game" back={() => router.back()} />
        <View className="px-5 pt-4 gap-3">
          <Skeleton height={132} radius={4} />
          <Skeleton height={16} width="35%" />
          <Skeleton height={88} radius={6} />
          <Skeleton height={16} width="30%" />
          <Skeleton height={120} radius={6} />
        </View>
      </SafeAreaView>
    );
  }

  if (!game) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="game" back={() => router.back()} />
        <View className="flex-1 items-center justify-center px-6">
          <Body tone="muted" className="text-center">
            {isError
              ? "This game could not be loaded. Check your connection and try again."
              : "This game is no longer available on PADA.org."}
          </Body>
        </View>
      </SafeAreaView>
    );
  }

  const venue = resolveGameLocation(game, eventFields, event);
  const venueAddress = formatLocationAddress(venue) || venue?.name || "";

  const handleDirections = () => {
    openGoogleMapsDirections(venue, game.fieldName);
  };

  const homeName = game.teamName ?? game.score?.homeTeamName ?? "Home";
  const awayName = game.opponentName ?? game.score?.awayTeamName ?? "Away";
  const fieldMap = fieldMapFor(game.fieldName);

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader title="game" subtitle={game.eventName ?? "PADA.org"} back={() => router.back()} />

      <DeferredScrollView
        className="flex-1"
        contentContainerClassName="px-5 pt-4 pb-8"
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      >
        <View className="bg-primary p-5">
          <Eyebrow style={{ color: colors.txtInverse }} className="text-[10px] tracking-[0.2em]">
            {game.status === "completed" ? "final" : game.status === "in_progress" ? "live now" : "scheduled"}
          </Eyebrow>
          <View className="mt-3 flex-row items-center gap-3">
            <Avatar uri={game.homeTeamLogoUrl} name={homeName} size="md" border={false} />
            <View className="flex-1">
              <TileTitle style={{ color: colors.txtInverse }} size="sm" numberOfLines={1}>
                {homeName}
              </TileTitle>
            </View>
            <View className="flex-1">
              <TileTitle style={{ color: colors.txtInverse }} size="sm" numberOfLines={1}>
                {awayName}
              </TileTitle>
            </View>
            <Avatar uri={game.awayTeamLogoUrl} name={awayName} size="md" border={false} />
          </View>
          <Body style={{ color: colors.txtInverse }} className="text-sm mt-3 font-normal">
            {formatApiDate(game.startDate, "EEEE, MMMM d 'at' h:mm a", "date tbd")}
          </Body>
        </View>

        <FreshnessPill
          updatedAt={dataUpdatedAt}
          isFetching={isFetching && !!game}
          isError={isError && !!game}
          className="mt-2"
        />

        {game.score && (() => {
          const { isHomeUserTeam: homeIsUser, isAwayUserTeam: awayIsUser, homeScoreTone, awayScoreTone } =
            getGameScoreDisplay(game, userTeamIds);
          return (
            <View className="mt-4">
              <SectionLabel>score</SectionLabel>
              <Card>
                <Card.Content className="gap-3">
                  <ScoreRow
                    name={game.score.homeTeamName}
                    score={game.score.homeScore}
                    logoUrl={game.homeTeamLogoUrl}
                    isUserTeam={homeIsUser}
                    scoreTone={homeScoreTone}
                  />
                  <ScoreRow
                    name={game.score.awayTeamName}
                    score={game.score.awayScore}
                    logoUrl={game.awayTeamLogoUrl}
                    isUserTeam={awayIsUser}
                    scoreTone={awayScoreTone}
                  />
                </Card.Content>
              </Card>
            </View>
          );
        })()}

        <View className="mt-4">
          <SectionLabel>details</SectionLabel>
          <Card>
            <Card.Content className="gap-3">
              {game.eventName && (
                <View>
                  <EyebrowTight tone="secondary">event</EyebrowTight>
                  <Subtitle tone="primary" className="mt-0.5">
                    {game.eventName}
                  </Subtitle>
                </View>
              )}
              {game.fieldName && (
                <View>
                  <EyebrowTight tone="secondary">field</EyebrowTight>
                  <Subtitle tone="primary" className="mt-0.5">
                    {game.fieldName}
                  </Subtitle>
                </View>
              )}
              {venueAddress ? (
                <View>
                  <EyebrowTight tone="secondary">venue</EyebrowTight>
                  <Subtitle tone="primary" className="mt-0.5">
                    {venueAddress}
                  </Subtitle>
                </View>
              ) : null}
            </Card.Content>
          </Card>
        </View>

        {/* Below-the-fold sections mount lazily as they approach the viewport. */}
        {fieldMap && (
          <LazySection>
            <View className="mt-4">
              <SectionLabel
                action={
                  <TouchableOpacity onPress={() => openInApp(EXTERNAL_URLS.fields, "Fields")}>
                    <Eyebrow tone="primaryAccent" className="tracking-[0.18em]">all</Eyebrow>
                  </TouchableOpacity>
                }
              >
                field map
              </SectionLabel>
              <Card>
                <TouchableOpacity
                  onPress={() => setIsMapExpanded((prev) => !prev)}
                  activeOpacity={0.9}
                  accessibilityRole="button"
                  accessibilityLabel={isMapExpanded ? "Collapse field map" : "Expand field map"}
                >
                  <View className="relative">
                    <RemoteImage
                      uri={fieldMap.imageUrl}
                      style={{ width: "100%", height: isMapExpanded ? 420 : 180 }}
                      contentFit="contain"
                      fallbackIcon="map-outline"
                      fallbackIconSize={36}
                      accessibilityLabel={fieldMap.label}
                      recyclingKey={fieldMap.imageUrl}
                    />
                    <View
                      className="absolute right-2.5 top-2.5 w-8 h-8 items-center justify-center border border-surface-border"
                      style={{ backgroundColor: colors.surfaceRaised }}
                      pointerEvents="none"
                    >
                      <Ionicons
                        name={isMapExpanded ? "contract-outline" : "expand-outline"}
                        size={18}
                        color={colors.txtPrimary}
                      />
                    </View>
                  </View>
                </TouchableOpacity>
                <Card.Content>
                  <EyebrowTight tone="secondary">{fieldMap.label}</EyebrowTight>
                </Card.Content>
              </Card>
            </View>
          </LazySection>
        )}

        <LazySection>
          <GameAttendanceSection
            game={game}
            isHomeUserTeam={isHomeUserTeam}
            isAwayUserTeam={isAwayUserTeam}
          />
        </LazySection>

        {venue && (hasAddressDetails(venue) || venue.name) && (
          <TouchableOpacity
            className="mt-4 flex-row items-center justify-center gap-2 py-4 bg-primary"
            onPress={handleDirections}
            activeOpacity={0.85}
          >
            <Ionicons name="navigate" size={18} color={colors.txtInverse} />
            <EyebrowTight style={{ color: colors.txtInverse }}>Directions</EyebrowTight>
          </TouchableOpacity>
        )}

        {canReportScore && game.eventId && (
          <TouchableOpacity
            className="mt-3 py-4 flex-row items-center justify-center gap-2"
            style={{ backgroundColor: colors.primary }}
            onPress={() => router.push(`/events/${game.eventId}/report-score?game=${game.id}`)}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={game.score ? "update score" : "report score"}
          >
            <Ionicons name="football-outline" size={18} color={colors.txtInverse} />
            <EyebrowTight style={{ color: colors.txtInverse }}>
              {game.score ? "update score" : "report score"}
            </EyebrowTight>
          </TouchableOpacity>
        )}

        {game.eventId && (
          <TouchableOpacity
            className="mt-3 bg-surface border border-surface-border py-4 flex-row items-center justify-center gap-2"
            onPress={() => router.push(`/events/${game.eventId}`)}
            activeOpacity={0.85}
          >
            <Ionicons name="trophy-outline" size={18} color={colors.txtPrimary} />
            <EyebrowTight tone="primary">View event</EyebrowTight>
          </TouchableOpacity>
        )}
      </DeferredScrollView>
    </SafeAreaView>
  );
}
