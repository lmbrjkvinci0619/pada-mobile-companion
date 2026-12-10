import React, { useMemo, useCallback, useState, useRef } from "react";
import {
  ScrollView,
  View,
  TouchableOpacity,
  RefreshControl,
  NativeScrollEvent,
  NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, type Href } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { format, isToday, isTomorrow, addMonths } from "date-fns";
import { parseApiDate, formatApiDate } from "@/lib/dateUtils";
import { useAuthStore } from "@/store/authStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useAnnouncements, useEvents, usePersonGames, useUserTeamIds } from "@/hooks/useApi";
import { isRegistrationOpen } from "@/lib/eventRegistration";
import { useColors } from "@/lib/tokens";
import { APP_NAME } from "@/constants/config";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Tile, TileGrid, TileCell } from "@/components/ui/Tile";
import { GameTile } from "@/components/ui/GameTile";
import { Hub, HubPanel, useHubMetrics } from "@/components/ui/Hub";
import { PivotPanorama } from "@/components/ui/Pivot";
import { SectionLabel, IconChip } from "@/components/ui/Page";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { PagerDots } from "@/components/ui/PagerDots";
import { DonateFooter } from "@/components/ui/DonateFooter";
import { Greeting, Body, Eyebrow, Subtitle, Label } from "@/components/ui";
import {
  buildPadaAlerts,
  filterAlertsByPreferences,
  type PadaAlert,
} from "@/lib/alerts";
import type { Event } from "@/types";
import { EXTERNAL_URLS, openInApp } from "@/lib/urlUtils";

function eventDateLabel(dateStr: string): string {
  const d = parseApiDate(dateStr);
  if (!d) return "date tbd";
  if (isToday(d)) return "Today";
  if (isTomorrow(d)) return "Tomorrow";
  return format(d, "EEE, MMM d");
}

function gameEyebrow(game: Event): string {
  const start = parseApiDate(game.startDate);
  if (!start) return "date tbd";
  return `${eventDateLabel(game.startDate!)} · ${format(start, "h:mm a")}`;
}

const AnnouncementRow = React.memo(function AnnouncementRow({
  ann,
}: {
  ann: { id: string; title: string; content: string; isUrgent: boolean; isRead?: boolean; createdAt: string };
}) {
  const colors = useColors();
  const accent = ann.isUrgent ? "danger" : "secondary";
  const iconName = ann.isUrgent ? "warning" : "megaphone";
  const accentColor = ann.isUrgent ? colors.danger : colors.secondary;
  return (
    <TouchableOpacity
      onPress={() => router.push(`/announcements/${ann.id}`)}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={`${ann.isUrgent ? "Urgent announcement" : "Announcement"}: ${ann.title}`}
      accessibilityState={{ selected: ann.isRead === false }}
      className="flex-row items-start gap-3 py-4 border-b border-surface-border"
    >
      <View className="w-9 h-9 items-center justify-center bg-surface-overlay border border-surface-border">
        <Ionicons name={iconName} size={18} color={accentColor} />
      </View>
      <View className="flex-1">
        <View className="flex-row items-center gap-2 mb-1">
          {!ann.isRead && (
            <View
              className="w-2 h-2"
              style={{ backgroundColor: colors.primary }}
              accessibilityLabel="unread"
            />
          )}
          {ann.isUrgent && <Badge label="Urgent" variant="danger" />}
          <Eyebrow tone="secondary" className="tracking-[0.12em]">
            {format(new Date(ann.createdAt), "MMM d")}
          </Eyebrow>
        </View>
        <Body
          tone={ann.isRead ? "secondary" : "primary"}
          className="text-sm leading-snug"
          numberOfLines={1}
        >
          {ann.title}
        </Body>
        <Subtitle tone="secondary" className="mt-1" numberOfLines={2}>
          {ann.content}
        </Subtitle>
      </View>
    </TouchableOpacity>
  );
});

const RegisteredEventCard = React.memo(function RegisteredEventCard({
  event,
}: {
  event: Event;
}) {
  const colors = useColors();
  const typeLabel = (event.rawType ?? event.type).trim().toLowerCase();
  return (
    <TouchableOpacity
      onPress={() => router.push(`/events/${event.id}`)}
      activeOpacity={0.85}
      className="mr-3"
      style={{ width: 168, height: 204 }}
      accessibilityLabel={event.title}
    >
      <View className="flex-1 border border-surface-border bg-surface" style={{ borderColor: colors.surfaceBorder }}>
        {event.imageUrl ? (
          <Image
            source={{ uri: event.imageUrl }}
            style={{ width: "100%", height: 92, backgroundColor: colors.surfaceOverlay }}
            contentFit="cover"
            transition={200}
            onError={() => {
              if (__DEV__) console.warn("event image failed:", event.imageUrl);
            }}
          />
        ) : (
          <View
            className="items-center justify-center"
            style={{ width: "100%", height: 92, backgroundColor: colors.surfaceOverlay }}
          >
            <Ionicons name="trophy-outline" size={22} color={colors.txtMuted} />
          </View>
        )}
        <View className="flex-1 justify-between p-3">
          <View>
            <View className="flex-row items-center justify-between gap-2">
              <Eyebrow tone="secondary" className="tracking-[0.14em]">
                {typeLabel}
              </Eyebrow>
              {isRegistrationOpen(event) && <Badge label="reg open" variant="success" />}
            </View>
            <Subtitle tone="primary" className="mt-1" numberOfLines={2}>
              {event.title}
            </Subtitle>
          </View>
          {event.startDate && (
            <Eyebrow tone="muted" className="mt-2 tracking-[0.1em]">
              {formatApiDate(event.startDate, "MMM d")}
            </Eyebrow>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default function HomeScreen() {
  const { user, isAuthenticated } = useAuthStore();
  const { notifications } = useSettingsStore();
  const gamesRange = useMemo(() => {
    const now = new Date();
    return {
      from: format(addMonths(now, -2), "yyyy-MM-dd"),
      to: format(addMonths(now, 6), "yyyy-MM-dd"),
    };
  }, []);
  const {
    data: myGames = [],
    isLoading: gamesLoading,
    refetch: refetchGames,
  } = usePersonGames(user?.id, gamesRange);
  const {
    data: currentEvents = [],
    isLoading: currentEventsLoading,
    refetch: refetchCurrentEvents,
  } = useEvents({ start: "current", orderBy: "start_date_asc", perPage: 50 });
  const {
    data: futureEvents = [],
    isLoading: futureEventsLoading,
    refetch: refetchFutureEvents,
  } = useEvents({ start: "future", orderBy: "start_date_asc", perPage: 50 });
  const eventsLoading = currentEventsLoading || futureEventsLoading;
  const refetchEvents = useCallback(
    () => Promise.all([refetchCurrentEvents(), refetchFutureEvents()]).then(() => undefined),
    [refetchCurrentEvents, refetchFutureEvents],
  );
  // Notification preferences control pushes, never feed visibility. A user who
  // mutes league pushes still needs to see league announcements in the app.
  const { data: announcements = [], isLoading: announcementsLoading, refetch: refetchAnnouncements } = useAnnouncements(user?.id || "");
  const userTeamIds = useUserTeamIds();
  const [refreshing, setRefreshing] = React.useState(false);

  const todayKey = format(new Date(), "yyyy-MM-dd");

  const upcomingGames = useMemo(
    () =>
      myGames
        .filter((g) => (g.startDate ?? "").slice(0, 10) >= todayKey)
        .filter((g) => g.status === "scheduled" || g.status === "in_progress")
        .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""))
        .slice(0, 4),
    [myGames, todayKey],
  );

  const recentGames = useMemo(
    () =>
      myGames
        .filter((g) => (g.startDate ?? "").slice(0, 10) < todayKey)
        .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""))
        .slice(0, 4),
    [myGames, todayKey],
  );

  // What PADA is offering right now: events open for registration first,
  // then everything else upcoming, earliest first.
  const upcomingEvents = useMemo(() => {
    const byId = new Map<string, Event>();
    for (const ev of [...currentEvents, ...futureEvents]) {
      if (ev.type !== "game") byId.set(ev.id, ev);
    }
    return Array.from(byId.values()).sort((a, b) => {
      const aOpen = isRegistrationOpen(a) ? 0 : 1;
      const bOpen = isRegistrationOpen(b) ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return (a.startDate ?? "").localeCompare(b.startDate ?? "");
    }).slice(0, 8);
  }, [currentEvents, futureEvents]);

  const myNextGame = upcomingGames[0] ?? null;

  const liveEvent = useMemo(
    () => myGames.find((g) => g.status === "in_progress") ?? null,
    [myGames],
  );

  const padaAlerts = useMemo(
    () => filterAlertsByPreferences(buildPadaAlerts(myGames, upcomingEvents), notifications),
    [myGames, upcomingEvents, notifications],
  );

  const urgentAlertCount = useMemo(
    () => padaAlerts.filter((a) => a.isUrgent).length,
    [padaAlerts],
  );

  const unreadAnnouncements = useMemo(
    () => announcements.filter((a) => !a.isRead).length,
    [announcements],
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refetchGames(), refetchEvents(), refetchAnnouncements()]);
    setRefreshing(false);
  }, [refetchGames, refetchEvents, refetchAnnouncements]);

  const isLoading = (gamesLoading || eventsLoading || announcementsLoading) &&
    myGames.length === 0 && upcomingEvents.length === 0;

  const [activePanel, setActivePanel] = useState(0);
  const activePanelRef = useRef(0);
  activePanelRef.current = activePanel;
  const { stride, panelWidth } = useHubMetrics();
  const hubRef = useRef<ScrollViewInstance | null>(null);
  const hasPannedRef = useRef(false);
  const onHubScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetX = e.nativeEvent.contentOffset.x;
      if (offsetX < 0) return;
      const idx = Math.round(offsetX / stride);
      if (idx !== activePanelRef.current && idx >= 0) {
        setActivePanel(idx);
        if (offsetX > 8) hasPannedRef.current = true;
      } else if (offsetX > 8) {
        hasPannedRef.current = true;
      }
    },
    [stride],
  );

  const goToPanel = useCallback(
    (idx: number) => {
      if (idx === activePanelRef.current) return;
      hasPannedRef.current = true;
      setActivePanel(idx);
      hubRef.current?.scrollTo({ x: idx * (panelWidth + 12), animated: true });
    },
    [panelWidth],
  );

  const greeting = isAuthenticated ? (user?.firstName ?? "player").toLowerCase() : "guest";

  const colors = useColors();

  /**
   * The user's own team, so matchups read from their side of the field
   * instead of always listing the home team first.
   */
  const matchupFor = useCallback(
    (game: Event) => {
      const home = {
        name: game.teamName ?? game.score?.homeTeamName,
        logoUrl: game.homeTeamLogoUrl,
        score: game.score?.homeScore,
        teamId: game.teamId,
      };
      const away = {
        name: game.opponentName ?? game.score?.awayTeamName,
        logoUrl: game.awayTeamLogoUrl,
        score: game.score?.awayScore,
        teamId: game.opponentId,
      };
      const mine =
        home.teamId && userTeamIds.has(home.teamId)
          ? home
          : away.teamId && userTeamIds.has(away.teamId)
            ? away
            : home;
      const theirs = mine === home ? away : home;
      return { mine, theirs, userTeamId: userTeamIds.has(mine.teamId ?? "") ? mine.teamId : undefined };
    },
    [userTeamIds],
  );

  const liveGame = liveEvent
    ? {
        eyebrow: "Live now",
        title: liveEvent.title,
        subtitle: liveEvent.teamName ?? "",
        accent: "danger" as const,
        onPress: () => router.push(`/games/${liveEvent.id}`),
      }
    : null;

  const nextGameMatch = myNextGame ? matchupFor(myNextGame) : null;
  const lastGameMatch = !myNextGame && recentGames[0] ? matchupFor(recentGames[0]) : null;

  const nextGameTile = myNextGame
    ? {
        eyebrow: eventDateLabel(myNextGame.startDate!),
        title: nextGameMatch?.theirs.name ? `vs ${nextGameMatch.theirs.name}` : myNextGame.title,
        subtitle: nextGameMatch?.mine.name ?? "",
        meta: myNextGame.location?.name,
        accent: "primary" as const,
        onPress: () => router.push(`/games/${myNextGame.id}`),
      }
    : recentGames[0]
      ? {
          eyebrow: "last game",
          title: lastGameMatch?.theirs.name
            ? `vs ${lastGameMatch.theirs.name}`
            : recentGames[0].title,
          subtitle: lastGameMatch?.mine.name ?? "",
          meta: recentGames[0].location?.name,
          accent: "secondary" as const,
          onPress: () => router.push(`/games/${recentGames[0].id}`),
        }
      : null;

  const renderGameGrid = (games: Event[]) => (
    <TileGrid>
      {games.map((g) => (
        <TileCell key={g.id} basis="1/2">
          <GameTile
            game={g}
            userTeamIds={userTeamIds}
            eyebrow={gameEyebrow(g)}
            meta={g.fieldName ?? g.location?.name ?? g.eventName}
            onPress={() => router.push(`/games/${g.id}`)}
          />
        </TileCell>
      ))}
    </TileGrid>
  );

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <LoaderBar visible={isLoading} />
      <PivotPanorama
        title={APP_NAME}
        subtitle={format(new Date(), "EEEE, MMMM d").toLowerCase()}
        unread={unreadAnnouncements}
        right={
          <TouchableOpacity onPress={() => router.push("/(tabs)/profile")} activeOpacity={0.85}>
            <Avatar
              uri={user?.avatarUrl}
              name={user ? `${user.firstName} ${user.lastName}` : "Guest"}
              size="md"
            />
          </TouchableOpacity>
        }
      />

      <Hub ref={hubRef} className="flex-1" onScroll={onHubScroll} panelWidth={panelWidth}>
        <HubPanel title="home">
          {!hasPannedRef.current && activePanel === 0 && (
            <View
              className="absolute right-3 top-2 z-10 flex-row items-center gap-1 opacity-60"
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
            >
              <Eyebrow tone="secondary" className="tracking-[0.18em]">swipe</Eyebrow>
              <Ionicons name="chevron-forward" size={14} color={colors.txtSecondary} />
            </View>
          )}
          <ScrollView
            showsVerticalScrollIndicator={false}
            className="flex-1"
            contentContainerClassName="px-4 pb-8"
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
            }
          >
            <View className="mb-4">
              <Greeting numberOfLines={1}>hello, {greeting}</Greeting>
            </View>

            {!isAuthenticated && (
              <Tile
                size="wide"
                accent="secondary"
                eyebrow="welcome"
                title="Sign in to see your schedule"
                subtitle="teams, leagues, and live games"
                onPress={() => router.push("/(auth)/login")}
                icon={<Ionicons name="log-in-outline" size={28} color={colors.txtInverse} />}
              />
            )}

            <View className="h-3" />

            <TileGrid>
              {liveGame && (
                <TileCell basis="full">
                  <Tile
                    size="wide"
                    accent={liveGame.accent}
                    eyebrow={liveGame.eyebrow}
                    title={liveGame.title}
                    subtitle={liveGame.subtitle}
                    onPress={liveGame.onPress}
                  />
                </TileCell>
              )}
              {nextGameTile && (
                <TileCell basis="full">
                  <Tile
                    size="wide"
                    accent={nextGameTile.accent}
                    eyebrow={nextGameTile.eyebrow}
                    title={nextGameTile.title}
                    subtitle={nextGameTile.subtitle}
                    meta={nextGameTile.meta}
                    onPress={nextGameTile.onPress}
                  />
                </TileCell>
              )}
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="black"
                  title="Schedule"
                  onPress={() => router.push("/(tabs)/schedule")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="black"
                  title="My Teams"
                  onPress={() => router.push("/(tabs)/teams")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="black"
                  title="Alerts"
                  onPress={() => goToPanel(1)}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="success"
                  title="Profile"
                  onPress={() => router.push("/(tabs)/profile")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="success"
                  title="Settings"
                  onPress={() => router.push("/settings/profile")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="success"
                  title="PADA.org"
                  onPress={() => router.push("/p")}
                />
              </TileCell>
            </TileGrid>

            <View className="h-6" />

            <SectionLabel
              action={
                <TouchableOpacity onPress={() => router.push("/events" as Href)}>
                  <Eyebrow tone="primaryAccent" className="tracking-[0.18em]">all</Eyebrow>
                </TouchableOpacity>
              }
            >
              PADA Events
            </SectionLabel>

            {upcomingEvents.length === 0 ? (
              <EmptyState
                icon="trophy-outline"
                title="no open events"
                subtitle="Leagues and tournaments open for registration or starting soon will show up here."
                accent="muted"
              />
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} className="-mx-1">
                <View className="flex-row px-1">
                  {upcomingEvents.map((ev) => (
                    <RegisteredEventCard key={ev.id} event={ev} />
                  ))}
                </View>
              </ScrollView>
            )}

            <View className="h-6" />

            <SectionLabel
              action={
                <TouchableOpacity onPress={() => router.push("/(tabs)/schedule")}>
                  <Eyebrow tone="primaryAccent" className="tracking-[0.18em]">all</Eyebrow>
                </TouchableOpacity>
              }
            >
              next games
            </SectionLabel>

            {upcomingGames.length === 0 ? (
              <EmptyState
                icon="calendar-outline"
                title="no games scheduled"
                subtitle="When your team schedules a game, it will appear here."
                accent="muted"
              />
            ) : (
              renderGameGrid(upcomingGames)
            )}

            <View className="h-6" />

            <SectionLabel>recent games</SectionLabel>

            {recentGames.length === 0 ? (
              <EmptyState
                icon="time-outline"
                title="no past games"
                subtitle="Games your team has already played show up here."
                accent="muted"
              />
            ) : (
              renderGameGrid(recentGames)
            )}

            <View className="h-6" />

            <SectionLabel>About PADA</SectionLabel>
            <TouchableOpacity
              onPress={() => openInApp(EXTERNAL_URLS.about, "About PADA")}
              activeOpacity={0.85}
            >
              <Card variant="default">
                <View className="p-4 flex-row items-start gap-3">
                  <IconChip name="information-circle" color={colors.success} />
                  <View className="flex-1">
                    <Label tone="primary" className="tracking-[0.12em]">About PADA</Label>
                    <Subtitle tone="secondary" className="mt-1" numberOfLines={3}>
                      Founded in 1985, the Philadelphia Area Disc Alliance provides opportunities
                      to learn, teach, and play Ultimate while fostering community, character, and
                      competition across the greater Philadelphia region.
                    </Subtitle>
                  </View>
                </View>
              </Card>
            </TouchableOpacity>
          </ScrollView>
        </HubPanel>

        <HubPanel
          title="alerts"
          signal={unreadAnnouncements > 0 || urgentAlertCount > 0 ? "unread" : null}
        >
          <ScrollView
            showsVerticalScrollIndicator={false}
            className="flex-1"
            contentContainerClassName="px-4 pb-8"
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
            }
          >
            {padaAlerts.length > 0 && (
              <>
                <SectionLabel>pada alerts</SectionLabel>
                <View className="border-t border-surface-border mb-6">
                  {padaAlerts.slice(0, 5).map((alert) => {
                    const iconName =
                      alert.kind === "live_game"
                        ? "flash"
                        : alert.kind === "upcoming_game"
                          ? "calendar"
                          : alert.kind === "recent_score"
                            ? "trophy"
                            : "megaphone";
                    const accentColor = alert.isUrgent ? colors.danger : colors.primary;
                    return (
                      <TouchableOpacity
                        key={alert.id}
                        onPress={() => router.push(alert.href)}
                        activeOpacity={0.85}
                        className="flex-row items-start gap-3 py-4 border-b border-surface-border"
                      >
                        <View className="w-9 h-9 items-center justify-center bg-surface-overlay border border-surface-border">
                          <Ionicons name={iconName} size={18} color={accentColor} />
                        </View>
                        <View className="flex-1">
                          <View className="flex-row items-center gap-2 mb-1">
                            {alert.isUrgent && <Badge label="Alert" variant="danger" />}
                            {alert.timestamp && (
                              <Eyebrow tone="secondary" className="tracking-[0.12em]">
                                {formatApiDate(alert.timestamp, "MMM d")}
                              </Eyebrow>
                            )}
                          </View>
                          <Body tone="primary" className="text-sm leading-snug" numberOfLines={1}>
                            {alert.title}
                          </Body>
                          {alert.subtitle ? (
                            <Subtitle tone="secondary" className="mt-1" numberOfLines={1}>
                              {alert.subtitle}
                            </Subtitle>
                          ) : null}
                        </View>
                        <Ionicons name="chevron-forward" size={16} color={colors.txtSecondary} className="self-center" />
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </>
            )}

            <SectionLabel
              action={
                <TouchableOpacity onPress={() => router.push("/announcements")}>
                  <Eyebrow tone="primaryAccent" className="tracking-[0.18em]">all</Eyebrow>
                </TouchableOpacity>
              }
            >
              announcements
            </SectionLabel>

            {announcements.length === 0 ? (
              <EmptyState
                icon="megaphone-outline"
                title="no active announcements"
                subtitle="You're all caught up. PADA posts here when there's news."
                accent="muted"
              />
            ) : (
              <View className="border-t border-surface-border">
                {announcements.slice(0, 6).map((ann) => (
                  <AnnouncementRow key={ann.id} ann={ann} />
                ))}
              </View>
            )}

            <View className="h-6" />
            <SectionLabel>quick links</SectionLabel>
            <TileGrid>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="secondary"
                  eyebrow="pada"
                  title="New to PADA"
                  onPress={() => openInApp(EXTERNAL_URLS.newToPada, "New to PADA")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="warning"
                  eyebrow="pada"
                  title="Youth"
                  onPress={() => openInApp(EXTERNAL_URLS.youth, "Youth")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="success"
                  eyebrow="pada"
                  title="Fields"
                  onPress={() => openInApp(EXTERNAL_URLS.fields, "Fields")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="danger"
                  eyebrow="pada"
                  title="Donate"
                  onPress={() => openInApp(EXTERNAL_URLS.donate, "Donate")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="primary"
                  eyebrow="community"
                  title="Hall of Fame"
                  onPress={() => openInApp(EXTERNAL_URLS.hallOfFame, "Hall of Fame")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="magenta"
                  eyebrow="community"
                  title="Volunteer"
                  onPress={() => openInApp(EXTERNAL_URLS.volunteer, "Volunteering")}
                />
              </TileCell>
            </TileGrid>
          </ScrollView>
        </HubPanel>

        <HubPanel title="explore">
          <ScrollView
            showsVerticalScrollIndicator={false}
            className="flex-1"
            contentContainerClassName="px-4 pb-8"
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
            }
          >
            <SectionLabel
              action={
                <TouchableOpacity onPress={() => router.push("/p")}>
                  <Eyebrow tone="primaryAccent" className="tracking-[0.18em]">all</Eyebrow>
                </TouchableOpacity>
              }
            >
              PADA.org
            </SectionLabel>
            <TileGrid>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="primary"
                  eyebrow="rules"
                  title="PADA Rulebook"
                  onPress={() => openInApp(EXTERNAL_URLS.rules, "Rules")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="secondary"
                  eyebrow="resources"
                  title="Policies & Docs"
                  onPress={() => openInApp(EXTERNAL_URLS.resources, "Resources")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="warning"
                  eyebrow="community"
                  title="Hall of Fame"
                  onPress={() => openInApp(EXTERNAL_URLS.hallOfFame, "Hall of Fame")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="success"
                  eyebrow="community"
                  title="Volunteering"
                  onPress={() => openInApp(EXTERNAL_URLS.volunteer, "Volunteering")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="magenta"
                  eyebrow="news"
                  title="PADA News"
                  onPress={() => openInApp(EXTERNAL_URLS.posts, "PADA News")}
                />
              </TileCell>
              <TileCell basis="1/3">
                <Tile
                  size="small"
                  accent="purple"
                  eyebrow="pada"
                  title="Fields"
                  onPress={() => openInApp(EXTERNAL_URLS.fields, "Fields")}
                />
              </TileCell>
            </TileGrid>

            <View className="h-6" />

            <TouchableOpacity
              onPress={() => openInApp(EXTERNAL_URLS.about, "About PADA")}
              activeOpacity={0.85}
            >
              <Card variant="default">
                <View className="p-4 flex-row items-start gap-3">
                  <IconChip name="information-circle" color={colors.success} />
                  <View className="flex-1">
                    <Label tone="primary" className="tracking-[0.12em]">About PADA</Label>
                    <Subtitle tone="secondary" className="mt-1" numberOfLines={3}>
                      History, mission, and core values of the Philadelphia Area Disc Alliance.
                    </Subtitle>
                  </View>
                </View>
              </Card>
            </TouchableOpacity>
          </ScrollView>
        </HubPanel>
      </Hub>

      <View className="bg-bg border-t border-surface-border">
        <PagerDots count={3} active={activePanel} onSelect={goToPanel} />
      </View>
      <DonateFooter />
      <LoaderBar visible={refreshing || (eventsLoading && upcomingEvents.length > 0)} />
    </SafeAreaView>
  );
}
