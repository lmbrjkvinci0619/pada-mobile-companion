import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View,
  RefreshControl,
  TouchableOpacity,
  Alert,
  Share,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { useEvent, useTeam, useTeams, useGames, useEventFields, useEventDescription, useUserTeamIds, useMyTeamRole } from "@/hooks/useApi";
import { useScreenPerf } from "@/hooks/useScreenPerf";
import { getGameScoreDisplay, type ScoreTone } from "@/lib/gameScore";
import EventMap from "@/components/ui/EventMap";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { RemoteImage } from "@/components/ui/RemoteImage";
import { useScheduleExport } from "@/hooks/useApi";
import { canUserReportTeamScores } from "@/services/topscore";
import { withTeamRole } from "@/lib/roles";
import { useAuthStore } from "@/store/authStore";
import { formatApiDate } from "@/lib/dateUtils";
import { useColors } from "@/lib/tokens";
import { PADA_ORG_URL } from "@/constants/config";
import { Ionicons } from "@expo/vector-icons";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { DeferredScrollView, LazySection, useLazyVisible } from "@/components/ui/LazySection";
import { FreshnessPill } from "@/components/ui/FreshnessPill";
import { Skeleton } from "@/components/ui/Skeleton";
import { Title, Eyebrow, Body, EyebrowTight, Subtitle, Score, TileTitle } from "@/components/ui";
import { openGoogleMapsDirections } from "@/lib/maps";
import { openInApp, openUrl } from "@/lib/urlUtils";
import { queryKeys, queryPrefixes } from "@/lib/queryKeys";
import { refreshStale } from "@/lib/refresh";
import { prefetchGameDetail, prefetchTeamDetail } from "@/lib/prefetch";
import { useMarkInteractive } from "@/lib/observability";
import type { Event } from "@/types";

/**
 * Above-the-fold header + details render from `event` alone (plan §6.8 /
 * §8.4). Everything below the sentinel — fields/locations, prose, teams,
 * schedule, map — is gated on scroll proximity so the header is never blocked
 * by secondary queries.
 */
function EventDetailContent({ event }: { event: Event }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const lazy = useLazyVisible(420);
  const revealed = lazy.revealed;

  const isLeagueEvent = event.type !== "game";
  const eventTeamId = event.teamId;
  const { data: team } = useTeam(eventTeamId ?? "", {
    enabled: revealed && event.type === "game" && !!eventTeamId,
  });
  const myTeamRole = useMyTeamRole(eventTeamId, revealed && event.type === "game");
  const authorizedTeam = team ? withTeamRole(team, myTeamRole) : team;
  const { data: eventTeams = [] } = useTeams(
    { eventId: event.id, perPage: 100 },
    { enabled: revealed && isLeagueEvent },
  );
  const { data: eventGames = [] } = useGames(
    event.id,
    { eventId: event.id, perPage: 50 },
    { enabled: revealed && isLeagueEvent },
  );
  const userTeamIds = useUserTeamIds(revealed);
  const { data: eventFieldRows = [] } = useEventFields(event.id, { enabled: revealed });
  const { data: pageDescription } = useEventDescription(event.slug, {
    enabled: revealed && !!event.slug,
  });

  // Calendar export is fetched only when the button is pressed.
  const scheduleQuery = useScheduleExport(eventTeamId ?? "", { enabled: false });
  const [shareError, setShareError] = useState<string | null>(null);
  const [isOpeningCalendar, setIsOpeningCalendar] = useState(false);

  useEffect(() => {
    if (scheduleQuery.error) setShareError("Calendar sync is unavailable right now.");
    else if (scheduleQuery.data) setShareError(null);
  }, [scheduleQuery.data, scheduleQuery.error]);

  const eventFields = useMemo(() => {
    const seen = new Set<string>();
    for (const g of eventGames) {
      const name = g.fieldName ?? g.location?.name;
      if (name) seen.add(name);
    }
    for (const field of eventFieldRows) {
      if (field.name) seen.add(field.name);
    }
    return Array.from(seen);
  }, [eventGames, eventFieldRows]);

  // Leagues can span several venues; the API only embeds the primary one on
  // the event, so the full set comes from the venue of each field row.
  const venues = useMemo(() => {
    const byKey = new Map<string, { name: string; address?: string }>();
    for (const field of eventFieldRows) {
      const name = field.name ?? field.address ?? "";
      const address = field.address || field.city || "";
      if (!name) continue;
      const key = `${name}|${address}`;
      if (!byKey.has(key)) byKey.set(key, { name, address: address || undefined });
    }
    return Array.from(byKey.values());
  }, [eventFieldRows]);

  const canReportScore =
    event.type === "game" &&
    (event.status === "scheduled" ||
      event.status === "in_progress" ||
      event.status === "completed") &&
    canUserReportTeamScores(authorizedTeam, user);

  const eventTypeDisplay =
    event.rawType && event.rawType.toLowerCase() !== "other" ? event.rawType : event.type;

  const dateRangeText = event.startDate
    ? event.endDate && event.endDate.slice(0, 10) !== event.startDate.slice(0, 10)
      ? `${formatApiDate(event.startDate, "MMM d, yyyy")} – ${formatApiDate(event.endDate, "MMM d, yyyy")}`
      : formatApiDate(event.startDate, "EEEE, MMMM d, yyyy", "date tbd")
    : "date tbd";

  const cityStateZip = [event.location?.city, event.location?.state, event.location?.zip]
    .filter(Boolean)
    .join(", ");
  const locationSubline =
    event.location?.address ||
    (cityStateZip && cityStateZip.toLowerCase() !== (event.location?.name ?? "").toLowerCase()
      ? cityStateZip
      : "");

  const handleOpenDirections = () => {
    if (!event.location) return;
    openGoogleMapsDirections(event.location, event.location.name);
  };

  const handleAddToCalendar = async () => {
    setIsOpeningCalendar(true);
    try {
      let data = scheduleQuery.data;
      if (!data?.icsUrl && !data?.htmlUrl) {
        const result = await scheduleQuery.refetch();
        data = result.data ?? data;
      }
      const icsUrl = data?.icsUrl;
      const htmlUrl = data?.htmlUrl;
      if (!icsUrl && !htmlUrl) {
        Alert.alert(
          "Calendar Export",
          "ICal feed URL is not yet available. Once the team calendar is generated, it can be added to Google Calendar, Outlook, or Apple Calendar.",
        );
        return;
      }
      const candidate = htmlUrl || icsUrl!;
      try {
        await Share.share({
          message: candidate,
          url: candidate,
        });
      } catch {
        // Share dismissed or unavailable — fall back to opening the URL.
        openUrl(candidate);
      }
    } finally {
      setIsOpeningCalendar(false);
    }
  };

  return (
    <>
      <View className="bg-primary p-5">
        <Eyebrow style={{ color: colors.txtInverse }} className="text-[10px] tracking-[0.2em]">
          {eventTypeDisplay}
        </Eyebrow>
        <Title style={{ color: colors.txtInverse }} size="sm" className="mt-1">
          {event.title.toLowerCase()}
        </Title>
        <Body style={{ color: colors.txtInverse }} className="text-sm mt-2 font-normal">
          {dateRangeText}
        </Body>
      </View>

      {event.imageUrl && (
        <RemoteImage
          uri={event.imageUrl}
          style={{ width: "100%", height: 180 }}
          contentFit="contain"
          accessibilityLabel={`${event.title} photo`}
          recyclingKey={event.imageUrl}
        />
      )}

      <View className="mt-4">
        <SectionLabel>details</SectionLabel>
        <Card>
          <Card.Content className="gap-3">
            <View>
              <EyebrowTight tone="secondary">dates</EyebrowTight>
              <Subtitle tone="primary" className="mt-0.5">
                {dateRangeText}
              </Subtitle>
            </View>
            <View className="flex-row gap-6">
              <View className="flex-1">
                <EyebrowTight tone="secondary">type</EyebrowTight>
                <Subtitle tone="primary" className="mt-0.5 capitalize">
                  {eventTypeDisplay}
                </Subtitle>
              </View>
              <View className="flex-1">
                <EyebrowTight tone="secondary">status</EyebrowTight>
                <Subtitle tone="primary" className="mt-0.5 capitalize">
                  {event.status.replace(/_/g, " ")}
                </Subtitle>
              </View>
            </View>
            {event.division && (
              <View>
                <EyebrowTight tone="secondary">division</EyebrowTight>
                <Subtitle tone="primary" className="mt-0.5">
                  {event.division}
                </Subtitle>
              </View>
            )}
            {(event.registrationOpens || event.registrationCloses) && (
              <View>
                <EyebrowTight tone="secondary">registration</EyebrowTight>
                <Subtitle tone="primary" className="mt-0.5">
                  {event.registrationOpens
                    ? `opens ${formatApiDate(event.registrationOpens, "MMM d, yyyy", "date tbd")}`
                    : "opening date tbd"}
                  {event.registrationCloses
                    ? ` · closes ${formatApiDate(event.registrationCloses, "MMM d, yyyy")}`
                    : ""}
                </Subtitle>
              </View>
            )}
            {revealed && eventTeams.length > 0 && (
              <View>
                <EyebrowTight tone="secondary">teams</EyebrowTight>
                <Subtitle tone="primary" className="mt-0.5">
                  {`${eventTeams.length} ${eventTeams.length === 1 ? "team" : "teams"}`}
                </Subtitle>
              </View>
            )}
          </Card.Content>
        </Card>
      </View>

      {/* Scroll sentinel: reveals the secondary sections below the fold. */}
      <View onLayout={lazy.onLayout} style={{ height: 1 }} />

      {revealed && (
        <>
          <View className="h-4" />

          <SectionLabel>location</SectionLabel>
          <Card>
            <Card.Content>
              <TileTitle tone="primary">
                {event.location?.name ?? "tbd"}
              </TileTitle>
              {locationSubline ? (
                <Subtitle tone="secondary" className="mt-1">
                  {locationSubline}
                </Subtitle>
              ) : null}
              {venues.length > 0 && (venues.length > 1 || !event.location) && (
                <View className="mt-2 pt-2 border-t border-surface-border">
                  <EyebrowTight tone="secondary">venues · {venues.length}</EyebrowTight>
                  {venues.slice(0, 8).map((venue) => (
                    <Subtitle
                      key={`${venue.name}|${venue.address ?? ""}`}
                      tone="primary"
                      className="mt-0.5"
                      numberOfLines={2}
                    >
                      {venue.address && venue.address.toLowerCase() !== venue.name.toLowerCase()
                        ? `${venue.name} – ${venue.address}`
                        : venue.name}
                    </Subtitle>
                  ))}
                </View>
              )}
              {eventFields.length > 0 && (
                <View className="mt-2 pt-2 border-t border-surface-border">
                  <EyebrowTight tone="secondary">fields</EyebrowTight>
                  <Subtitle tone="primary" className="mt-0.5">
                    {eventFields.slice(0, 6).join(" · ")}
                    {eventFields.length > 6 ? ` (+${eventFields.length - 6} more)` : ""}
                  </Subtitle>
                </View>
              )}

              {event.location?.latitude != null && event.location.longitude != null && (
                <LazySection threshold={120}>
                  <View
                    className="mt-3 border border-surface-border overflow-hidden"
                    accessible
                    accessibilityLabel={`Map showing ${event.location?.name ?? "event location"} at ${event.location?.address ?? ""}`}
                    accessibilityRole="image"
                  >
                    <EventMap
                      latitude={event.location.latitude}
                      longitude={event.location.longitude}
                      title={event.location.name}
                    />
                  </View>
                </LazySection>
              )}

              {event.location && (event.location.latitude != null || event.location.address) && (
                <TouchableOpacity
                  className="mt-3 flex-row items-center justify-center gap-2 py-3"
                  style={{ backgroundColor: colors.primary }}
                  onPress={handleOpenDirections}
                  activeOpacity={0.85}
                >
                  <Ionicons name="navigate" size={18} color={colors.txtInverse} />
                  <EyebrowTight style={{ color: colors.txtInverse }}>Directions</EyebrowTight>
                </TouchableOpacity>
              )}
            </Card.Content>
          </Card>

          {(pageDescription || event.notes) && (
            <View className="mt-4">
              <SectionLabel>about</SectionLabel>
              <Card>
                <Card.Content>
                  <Body tone="primary" className="text-sm leading-6">
                    {pageDescription ?? event.notes}
                  </Body>
                </Card.Content>
              </Card>
            </View>
          )}

          {event.score && (() => {
            const { isHomeUserTeam, isAwayUserTeam, homeScoreTone, awayScoreTone } = getGameScoreDisplay(
              event,
              userTeamIds,
            );
            return (
              <View className="mt-4">
                <SectionLabel>score</SectionLabel>
                <Card>
                  <Card.Content className="gap-3">
                    <ScoreRow
                      name={event.score.homeTeamName}
                      score={event.score.homeScore}
                      isUserTeam={isHomeUserTeam}
                      scoreTone={homeScoreTone}
                    />
                    <ScoreRow
                      name={event.score.awayTeamName}
                      score={event.score.awayScore}
                      isUserTeam={isAwayUserTeam}
                      scoreTone={awayScoreTone}
                    />
                  </Card.Content>
                </Card>
              </View>
            );
          })()}

          {canReportScore && (
            <View className="mt-6">
              <Button
                label={event.score ? "Update Score" : "Report Score"}
                onPress={() => router.push(`/events/${event.id}/report-score`)}
                variant="primary"
              />
            </View>
          )}

          {eventTeams.length > 0 && (
            <View className="mt-4">
              <SectionLabel>teams · {eventTeams.length}</SectionLabel>
              <Card>
                <Card.Content className="gap-2">
                  {eventTeams.slice(0, 12).map((t, index, arr) => (
                    <TouchableOpacity
                      key={t.id}
                      onPress={() => router.push(`/teams/${t.id}`)}
                      onPressIn={() => prefetchTeamDetail(queryClient, t.id)}
                      activeOpacity={0.85}
                      className={`flex-row items-center gap-3 py-1.5 ${index < arr.length - 1 ? "border-b border-surface-border" : ""}`}
                    >
                      <Avatar uri={t.logoUrl} name={t.name} size="sm" border={false} />
                      <Subtitle tone="primary" className="flex-1 font-medium" numberOfLines={1}>
                        {t.name}
                      </Subtitle>
                      {t.division && (
                        <Badge label={t.division} variant="ghost" />
                      )}
                      <Ionicons name="chevron-forward" size={16} color={colors.txtSecondary} />
                    </TouchableOpacity>
                  ))}
                  {eventTeams.length > 12 && (
                    <Subtitle tone="muted" className="text-center pt-1">
                      +{eventTeams.length - 12} more teams
                    </Subtitle>
                  )}
                </Card.Content>
              </Card>
            </View>
          )}

          {eventGames.length > 0 && (
            <View className="mt-4">
              <SectionLabel>schedule · {eventGames.length}</SectionLabel>
              <Card>
                <Card.Content className="gap-2">
                  {eventGames.slice(0, 10).map((g, index, arr) => (
                    <TouchableOpacity
                      key={g.id}
                      onPress={() => router.push(`/games/${g.id}`)}
                      onPressIn={() => prefetchGameDetail(queryClient, g.id)}
                      activeOpacity={0.85}
                      className={`flex-row items-center justify-between py-2 ${index < arr.length - 1 ? "border-b border-surface-border" : ""} gap-3`}
                    >
                      <View className="flex-1">
                        <Subtitle tone="primary" className="font-medium" numberOfLines={1}>
                          {g.title}
                        </Subtitle>
                        <EyebrowTight tone="secondary" className="mt-0.5" numberOfLines={1}>
                          {formatApiDate(g.startDate, "MMM d · h:mm a", "TBD")}
                          {g.fieldName ? ` · ${g.fieldName}` : ""}
                        </EyebrowTight>
                      </View>
                      {g.score ? (
                        <Subtitle tone="primary" className="font-semibold tabular-nums">
                          {g.score.homeScore}–{g.score.awayScore}
                        </Subtitle>
                      ) : (
                        <Ionicons name="chevron-forward" size={16} color={colors.txtSecondary} />
                      )}
                    </TouchableOpacity>
                  ))}
                </Card.Content>
              </Card>
            </View>
          )}

          {event.slug && (
            <TouchableOpacity
              className="mt-4 bg-surface border border-surface-border py-4 flex-row items-center justify-center gap-2"
              onPress={() => openInApp(`${PADA_ORG_URL}/e/${event.slug}`, event.title)}
              activeOpacity={0.85}
            >
              <Ionicons name="open-outline" size={18} color={colors.txtPrimary} />
              <EyebrowTight tone="primary">view on PADA.org</EyebrowTight>
            </TouchableOpacity>
          )}

          {eventTeamId && (
            <TouchableOpacity
              className="mt-4 bg-surface border border-surface-border py-4 flex-row items-center justify-center gap-2"
              onPress={handleAddToCalendar}
              disabled={isOpeningCalendar}
              accessibilityRole="button"
              accessibilityLabel="add event to calendar"
              activeOpacity={0.85}
            >
              <Ionicons name="calendar-outline" size={20} color={colors.txtPrimary} />
              <EyebrowTight tone="primary">
                {isOpeningCalendar ? "opening calendar..." : "add to calendar"}
              </EyebrowTight>
            </TouchableOpacity>
          )}

          {shareError && (
            <Body tone="muted" className="text-xs text-center mt-2">
              {shareError}
            </Body>
          )}
          <View className="h-4" />
        </>
      )}
    </>
  );
}

export default function EventDetailScreen() {
  useAuthRedirect();
  const colors = useColors();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const {
    data: event,
    isLoading,
    isFetching,
    isStale,
    isError: isEventError,
    dataUpdatedAt,
    refetch: refetchEvent,
  } = useEvent(id ?? "");
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    if (!id) return;
    setRefreshing(true);
    try {
      const prefixes: Array<readonly unknown[]> = [
        queryKeys.events.byId(id),
        queryPrefixes.eventFields(id),
        queryPrefixes.eventStandings(id),
        queryPrefixes.eventBracket(id),
        ["events", "page-description"],
        ["teams", "event", id],
        ["games", "event", id],
      ];
      await refreshStale(queryClient, prefixes, { surface: "event" });
    } finally {
      setRefreshing(false);
    }
  }, [queryClient, id]);

  useMarkInteractive(!isLoading);
  useScreenPerf("/events/[id]", {
    hasCache: !!event || !isLoading,
    isFresh: !!event && !isFetching && !isStale,
    interactive: !isLoading,
  });

  if (isLoading && !event) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="event" back={() => router.back()} />
        <View className="px-5 pt-4 gap-3">
          <Skeleton height={108} radius={4} />
          <Skeleton height={16} width="30%" />
          <Skeleton height={150} radius={6} />
        </View>
      </SafeAreaView>
    );
  }

  if (isEventError || !event) {
    return (
      <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
        <PageHeader title="event details" back={() => router.back()} />
        <View className="flex-1 items-center justify-center px-8">
          <Body tone="muted" className="text-center">Event could not be loaded. Check your connection and try again.</Body>
          <TouchableOpacity
            onPress={() => refetchEvent()}
            className="mt-4 px-5 py-3 bg-primary"
            accessibilityRole="button"
            accessibilityLabel="retry loading event"
          >
            <Body tone="inverse">try again</Body>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const eventTypeDisplay =
    event.rawType && event.rawType.toLowerCase() !== "other" ? event.rawType : event.type;

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title="event"
        subtitle={event.teamName || event.division || eventTypeDisplay}
        back={() => router.back()}
      />

      <DeferredScrollView
        className="flex-1"
        contentContainerClassName="px-5 pt-4 pb-8"
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      >
        <FreshnessPill
          updatedAt={dataUpdatedAt}
          isFetching={isFetching && !!event}
          isError={isEventError && !!event}
          className="mb-2"
        />
        <EventDetailContent event={event} />
      </DeferredScrollView>
    </SafeAreaView>
  );
}

function ScoreRow({
  name,
  score,
  isUserTeam,
  scoreTone = "primary",
}: {
  name: string;
  score: number;
  isUserTeam?: boolean;
  scoreTone?: ScoreTone;
}) {
  const colors = useColors();
  const scoreColor =
    scoreTone === "success" ? colors.success : scoreTone === "danger" ? colors.danger : colors.txtPrimary;
  return (
    <View className="flex-row items-center justify-between">
      <TileTitle
        tone={isUserTeam ? "primaryAccent" : "primary"}
        className="flex-1"
        style={isUserTeam ? { color: colors.primary } : undefined}
      >
        {name}
      </TileTitle>
      <Score tone={scoreTone} style={{ color: scoreColor }}>
        {score}
      </Score>
    </View>
  );
}
