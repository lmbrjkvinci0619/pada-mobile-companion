import React, { useMemo, useState } from "react";
import { View, ScrollView, TouchableOpacity } from "react-native";
import { Image } from "expo-image";
import { useLocalSearchParams, router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { formatApiDate } from "@/lib/dateUtils";
import { useGameById, useEvent, useEventFields, useGameAppearances, useTeamRoster, useUserTeamIds, useTeam, useMyTeamRole } from "@/hooks/useApi";
import { getGameScoreDisplay, type ScoreTone } from "@/lib/gameScore";
import { canUserReportTeamScores } from "@/services/topscore";
import { withTeamRole } from "@/lib/roles";
import { useAuthStore } from "@/store/authStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useColors } from "@/lib/tokens";
import { fieldMapFor } from "@/lib/fields";
import {
  resolveGameLocation,
  formatLocationAddress,
  hasAddressDetails,
  openGoogleMapsDirections,
} from "@/lib/maps";
import { memberDisplayName } from "@/lib/roster";
import type { TeamMember } from "@/types";
import { Card } from "@/components/ui/Card";
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Title, Eyebrow, Body, EyebrowTight, Subtitle, Score, TileTitle } from "@/components/ui";
import { EXTERNAL_URLS, openInApp } from "@/lib/urlUtils";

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

function AttendanceCard({ member }: { member: TeamMember }) {
  const displayName = memberDisplayName(member);
  return (
    <View style={{ width: "25%" }} className="p-1">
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
      </View>
    </View>
  );
}

function AttendanceGrid({ members }: { members: TeamMember[] }) {
  return (
    <View className="flex-row flex-wrap -mx-1 mt-1.5">
      {members.map((member) => (
        <AttendanceCard key={member.personId} member={member} />
      ))}
    </View>
  );
}

export default function GameDetailScreen() {
  useAuthRedirect();
  const colors = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: game, isLoading } = useGameById(id);
  const userTeamIds = useUserTeamIds();
  const { data: event } = useEvent(game?.eventId ?? "");
  const { data: eventFields = [] } = useEventFields(game?.eventId);

  const { data: appearances = [] } = useGameAppearances(id);
  const { data: homeRoster = [] } = useTeamRoster(game?.teamId ?? "", { eventId: game?.eventId });
  const { data: awayRoster = [] } = useTeamRoster(game?.opponentId ?? "", { eventId: game?.eventId });

  const isHomeUserTeam = !!(game?.teamId && userTeamIds.has(game.teamId));
  const isAwayUserTeam = !!(game?.opponentId && userTeamIds.has(game.opponentId));

  const { user } = useAuthStore();
  const { data: homeTeam } = useTeam(game?.teamId ?? "");
  const { data: awayTeam } = useTeam(game?.opponentId ?? "");
  const homeTeamRole = useMyTeamRole(game?.teamId);
  const awayTeamRole = useMyTeamRole(game?.opponentId);
  const canReportScore =
    !!game &&
    game.status !== "cancelled" &&
    (canUserReportTeamScores(homeTeam ? withTeamRole(homeTeam, homeTeamRole) : undefined, user) ||
      canUserReportTeamScores(awayTeam ? withTeamRole(awayTeam, awayTeamRole) : undefined, user));

  const rosterByPerson = useMemo(() => {
    const map = new Map<string, TeamMember>();
    const activeRosters: TeamMember[] = [];
    if (isHomeUserTeam) activeRosters.push(...homeRoster);
    if (isAwayUserTeam) activeRosters.push(...awayRoster);
    for (const member of activeRosters) {
      map.set(member.personId, member);
    }
    return map;
  }, [homeRoster, awayRoster, isHomeUserTeam, isAwayUserTeam]);

  const [isMapExpanded, setIsMapExpanded] = useState(false);

  const { attending, maybe, notAttending } = useMemo(() => {
    const yes: TeamMember[] = [];
    const m: TeamMember[] = [];
    const no: TeamMember[] = [];
    for (const appearance of appearances) {
      const member = rosterByPerson.get(appearance.personId);
      if (!member) continue;
      if (appearance.status === "attending") yes.push(member);
      else if (appearance.status === "maybe") m.push(member);
      else no.push(member);
    }
    return { attending: yes, maybe: m, notAttending: no };
  }, [appearances, rosterByPerson]);

  if (isLoading) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="game" back={() => router.back()} />
        <LoaderBar visible />
      </SafeAreaView>
    );
  }

  if (!game) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="game" back={() => router.back()} />
        <View className="flex-1 items-center justify-center px-6">
          <Body tone="muted" className="text-center">
            This game is no longer available on PADA.org.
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

      <ScrollView className="flex-1" contentContainerClassName="px-5 pt-4 pb-8" showsVerticalScrollIndicator={false}>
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

        {game.score && (() => {
          const { isHomeUserTeam, isAwayUserTeam, homeScoreTone, awayScoreTone } = getGameScoreDisplay(
            game,
            userTeamIds,
          );
          return (
            <View className="mt-4">
              <SectionLabel>score</SectionLabel>
              <Card>
                <Card.Content className="gap-3">
                  <ScoreRow
                    name={game.score.homeTeamName}
                    score={game.score.homeScore}
                    logoUrl={game.homeTeamLogoUrl}
                    isUserTeam={isHomeUserTeam}
                    scoreTone={homeScoreTone}
                  />
                  <ScoreRow
                    name={game.score.awayTeamName}
                    score={game.score.awayScore}
                    logoUrl={game.awayTeamLogoUrl}
                    isUserTeam={isAwayUserTeam}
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

        {fieldMap && (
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
                  <Image
                    source={{ uri: fieldMap.imageUrl }}
                    style={{
                      width: "100%",
                      height: isMapExpanded ? 420 : 180,
                      backgroundColor: colors.surfaceOverlay,
                    }}
                    contentFit="contain"
                    transition={200}
                    cachePolicy="disk"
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
        )}

        {(isHomeUserTeam || isAwayUserTeam) &&
          (attending.length > 0 || maybe.length > 0 || notAttending.length > 0) && (
          <View className="mt-4">
            <SectionLabel>attendance</SectionLabel>
            <Card>
              <Card.Content className="gap-3">
                <View>
                  <EyebrowTight tone="success">attending · {attending.length}</EyebrowTight>
                  {attending.length === 0 ? (
                    <Subtitle tone="muted" className="mt-1">
                      Nobody has signed up yet.
                    </Subtitle>
                  ) : (
                    <AttendanceGrid members={attending} />
                  )}
                </View>

                {maybe.length > 0 && (
                  <View className="border-t border-surface-border pt-3">
                    <EyebrowTight tone="warning">maybe · {maybe.length}</EyebrowTight>
                    <AttendanceGrid members={maybe} />
                  </View>
                )}

                {notAttending.length > 0 && (
                  <View className="border-t border-surface-border pt-3">
                    <EyebrowTight tone="muted">not attending · {notAttending.length}</EyebrowTight>
                    <AttendanceGrid members={notAttending} />
                  </View>
                )}
              </Card.Content>
            </Card>
          </View>
        )}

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
      </ScrollView>
    </SafeAreaView>
  );
}
