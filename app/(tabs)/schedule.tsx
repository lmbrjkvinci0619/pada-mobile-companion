import React, { useState, useMemo, useCallback } from "react";
import { View, FlatList, RefreshControl, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Calendar, DateData } from "react-native-calendars";
import {
  format,
  isSameDay,
  addDays,
  addWeeks,
  startOfWeek,
} from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { parseApiDate } from "@/lib/dateUtils";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { usePersonGames, useUserTeamIds } from "@/hooks/useApi";
import { useScreenPerf } from "@/hooks/useScreenPerf";
import { getGameScoreDisplay } from "@/lib/gameScore";
import { useColors } from "@/lib/tokens";
import { useMarkInteractive } from "@/lib/observability";
import { canonicalPersonGamesRange } from "@/lib/gamesRange";
import { refreshStale } from "@/lib/refresh";
import { queryKeys } from "@/lib/queryKeys";
import { prefetchGameDetail } from "@/lib/prefetch";
import type { Event } from "@/types";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { Segmented } from "@/components/ui/SegmentedControl";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { FreshnessPill } from "@/components/ui/FreshnessPill";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Body, EyebrowTight, Score, TileTitle } from "@/components/ui";
import { Avatar } from "@/components/ui/Avatar";
import { cn } from "@/utils/cn";

type ScheduleView = "week" | "month";

function dayKey(value: string | undefined): string | null {
  if (!value) return null;
  return value.slice(0, 10);
}

const GameCard = React.memo(function GameCard({
  game,
  userTeamIds,
  onPress,
  onPressIn,
}: {
  game: Event;
  userTeamIds: ReadonlySet<string>;
  onPress: () => void;
  onPressIn?: () => void;
}) {
  const colors = useColors();
  const start = parseApiDate(game.startDate);
  const dateLabel = start ? format(start, "MMM d") : "TBD";
  const time = start ? format(start, "h:mm") : "--:--";
  const ampm = start ? format(start, "a") : "";
  const played = game.status === "completed" && game.score;
  const homeName = game.teamName ?? game.score?.homeTeamName;
  const awayName = game.opponentName ?? game.score?.awayTeamName;
  const { isHomeUserTeam, isAwayUserTeam, homeScoreTone, awayScoreTone } = getGameScoreDisplay(
    game,
    userTeamIds,
  );

  return (
    <TouchableOpacity onPress={onPress} onPressIn={onPressIn} activeOpacity={0.85} className="mb-3">
      <View className="flex-row bg-surface border border-surface-border">
        <View
          className="w-16 items-center justify-center py-4 border-r border-surface-border"
          style={{ backgroundColor: colors.primary }}
        >
          <EyebrowTight style={{ color: colors.txtInverse }} className="mb-1 opacity-90">
            {dateLabel}
          </EyebrowTight>
          <EyebrowTight style={{ color: colors.txtInverse }} className="text-base">{time}</EyebrowTight>
          <EyebrowTight style={{ color: colors.txtInverse }}>{ampm}</EyebrowTight>
        </View>
        <View className="flex-1 p-4">
          <View className="gap-2">
            <View className="flex-row items-center gap-2">
              <Avatar uri={game.homeTeamLogoUrl} name={homeName ?? "Home"} size="xs" border={false} />
              <TileTitle
                tone={isHomeUserTeam ? "primaryAccent" : "primary"}
                numberOfLines={1}
                className="flex-1 text-sm"
                style={isHomeUserTeam ? { color: colors.primary } : undefined}
              >
                {homeName ?? "Home"}
              </TileTitle>
              {played && (
                <Score tone={homeScoreTone} className="text-xl">
                  {game.score!.homeScore}
                </Score>
              )}
            </View>
            <View className="flex-row items-center gap-2">
              <Avatar uri={game.awayTeamLogoUrl} name={awayName ?? "Away"} size="xs" border={false} />
              <TileTitle
                tone={isAwayUserTeam ? "primaryAccent" : "secondary"}
                numberOfLines={1}
                className="flex-1 text-sm"
                style={isAwayUserTeam ? { color: colors.primary } : undefined}
              >
                {awayName ?? "Away"}
              </TileTitle>
              {played && (
                <Score tone={awayScoreTone} className="text-xl">
                  {game.score!.awayScore}
                </Score>
              )}
            </View>
          </View>
          <EyebrowTight tone="secondary" className="mt-2" numberOfLines={1}>
            {[game.eventName, game.fieldName].filter(Boolean).join(" · ") || "PADA.org"}
          </EyebrowTight>
        </View>
        <View className="pr-4 self-center">
          <Ionicons name="chevron-forward" size={18} color={colors.txtSecondary} />
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default function ScheduleScreen() {
  const { user } = useAuthStore();
  const [view, setView] = useState<ScheduleView>("week");
  const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), "yyyy-MM-dd"));
  const [anchor, setAnchor] = useState<Date>(new Date());
  const [refreshing, setRefreshing] = useState(false);
  const colors = useColors();
  const queryClient = useQueryClient();

  // Same canonical ±6 month window as Home (plan §6.5) so navigation
  // between the two screens reuses one cache entry.
  const range = useMemo(() => canonicalPersonGamesRange(), []);

  const {
    data: games = [],
    isLoading,
    isFetching,
    isStale,
    isError,
    dataUpdatedAt,
  } = usePersonGames(user?.id, range);
  const userTeamIds = useUserTeamIds();

  const hasGames = games.length > 0;
  useMarkInteractive(!isLoading && !isFetching);
  useScreenPerf("/(tabs)/schedule", {
    hasCache: hasGames || !isLoading,
    isFresh: !isLoading && !isStale,
    interactive: !isLoading,
  });

  const datedGames = useMemo(
    () =>
      games
        .filter((g) => !!g.startDate)
        .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? "")),
    [games],
  );

  const gamesByDay = useMemo(() => {
    const map = new Map<string, Event[]>();
    for (const game of datedGames) {
      const key = dayKey(game.startDate);
      if (!key) continue;
      const bucket = map.get(key);
      if (bucket) bucket.push(game);
      else map.set(key, [game]);
    }
    return map;
  }, [datedGames]);

  const selectedGames = gamesByDay.get(selectedDate) ?? [];

  const recentFirst = useMemo(
    () => [...datedGames].reverse(),
    [datedGames],
  );

  const markedDates = useMemo(() => {
    const marks: Record<string, {
      selected?: boolean;
      customStyles?: {
        container?: Record<string, unknown>;
        text?: Record<string, unknown>;
      };
    }> = {};
    for (const key of gamesByDay.keys()) {
      marks[key] = {
        customStyles: {
          container: {
            borderWidth: 1.5,
            borderColor: colors.primary,
            backgroundColor: colors.primary50,
            borderRadius: 4,
          },
          text: {
            color: colors.primary,
            fontWeight: "600",
          },
        },
      };
    }
    marks[selectedDate] = {
      selected: true,
      customStyles: {
        container: {
          backgroundColor: colors.primary,
          borderRadius: 4,
          borderWidth: gamesByDay.has(selectedDate) ? 1.5 : 0,
          borderColor: colors.primary,
        },
        text: {
          color: colors.txtInverse,
          fontWeight: "600",
        },
      },
    };
    return marks;
  }, [gamesByDay, selectedDate, colors.primary, colors.primary50, colors.txtInverse]);

  const calendarTheme = useMemo(
    () =>
      Object.freeze({
        calendarBackground: colors.bg,
        textSectionTitleColor: colors.txtSecondary,
        selectedDayBackgroundColor: colors.primary,
        selectedDayTextColor: colors.txtInverse,
        todayTextColor: colors.primary,
        dayTextColor: colors.txtPrimary,
        textDisabledColor: colors.surfaceBorder,
        dotColor: colors.primary,
        selectedDotColor: colors.txtInverse,
        arrowColor: colors.txtPrimary,
        monthTextColor: colors.txtPrimary,
        textDayFontFamily: "Inter_400Regular",
        textDayFontWeight: "400",
        textMonthFontFamily: "Inter_300Light",
        textMonthFontWeight: "300",
        textDayHeaderFontFamily: "Inter_600SemiBold",
        textDayHeaderFontWeight: "600",
      }),
    [colors],
  );

  const weekDays = useMemo(() => {
    const weekStart = startOfWeek(anchor, { weekStartsOn: 0 });
    return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  }, [anchor]);

  const weekLabel = useMemo(
    () => `${format(weekDays[0], "MMM d")} – ${format(weekDays[6], "MMM d, yyyy")}`,
    [weekDays],
  );

  const shiftWeek = useCallback((direction: 1 | -1) => {
    setAnchor((current) => addWeeks(current, direction));
  }, []);

  const goToToday = useCallback(() => {
    const today = new Date();
    setAnchor(today);
    setSelectedDate(format(today, "yyyy-MM-dd"));
  }, []);

  const goToLatestGame = useCallback(() => {
    const latest = recentFirst[0];
    if (!latest?.startDate) return;
    const date = parseApiDate(latest.startDate);
    if (!date) return;
    setAnchor(date);
    setSelectedDate(format(date, "yyyy-MM-dd"));
  }, [recentFirst]);

  const handleDayPress = useCallback((day: DateData) => {
    setSelectedDate(day.dateString);
    setAnchor(parseApiDate(day.dateString) ?? new Date());
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      // Stale-only refresh (plan §10.2); live/today games are staleTime 0 so
      // they are always included.
      const prefixes = user?.id
        ? [queryKeys.events.personGamesPrefix(user.id)]
        : [queryKeys.events.personGamesPrefix()];
      await refreshStale(queryClient, prefixes, { surface: "schedule" });
    } finally {
      setRefreshing(false);
    }
  }, [queryClient, user?.id]);

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top"]}>
      <PageHeader title="schedule" subtitle="your games" />
      <LoaderBar visible={(refreshing || isFetching) && hasGames} />

      <View className="px-5 pt-3 pb-2 flex-row items-center gap-2">
        <View className="flex-1">
          <Segmented
            options={[
              { key: "week", label: "week" },
              { key: "month", label: "month" },
            ]}
            value={view}
            onChange={setView}
          />
        </View>
        <TouchableOpacity
          onPress={goToLatestGame}
          activeOpacity={0.85}
          accessibilityLabel="jump to latest game"
          disabled={recentFirst.length === 0}
          className="border border-surface-border px-3 py-3 bg-surface"
        >
          <EyebrowTight tone="secondary">latest</EyebrowTight>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={goToToday}
          activeOpacity={0.85}
          accessibilityLabel="jump to today"
          className="border border-surface-border px-3 py-3 bg-surface"
        >
          <EyebrowTight tone="secondary">today</EyebrowTight>
        </TouchableOpacity>
      </View>

      <FlatList
        className="flex-1"
        data={recentFirst}
        keyExtractor={(game) => game.id}
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        removeClippedSubviews
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
        contentContainerStyle={{ paddingBottom: 32 }}
        renderItem={({ item }) => (
          <View className="px-5">
            <GameCard
              game={item}
              userTeamIds={userTeamIds}
              onPress={() => router.push(`/games/${item.id}`)}
              onPressIn={() => prefetchGameDetail(queryClient, item.id)}
            />
          </View>
        )}
        ListHeaderComponent={
          <>
            <View className="px-5 pt-2">
              <FreshnessPill
                updatedAt={dataUpdatedAt}
                isFetching={isFetching && hasGames}
                isError={isError && hasGames}
              />
            </View>
            <View className="mx-4 mt-3 border border-surface-border bg-surface">
              {view === "week" && (
                <View className="flex-row items-center justify-between px-3 pt-3">
                  <TouchableOpacity onPress={() => shiftWeek(-1)} activeOpacity={0.85} className="p-2" accessibilityRole="button" accessibilityLabel="previous week">
                    <Ionicons name="chevron-back" size={18} color={colors.txtPrimary} />
                  </TouchableOpacity>
                  <EyebrowTight tone="primary" className="tracking-[0.14em]">
                    {weekLabel}
                  </EyebrowTight>
                  <TouchableOpacity onPress={() => shiftWeek(1)} activeOpacity={0.85} className="p-2" accessibilityRole="button" accessibilityLabel="next week">
                    <Ionicons name="chevron-forward" size={18} color={colors.txtPrimary} />
                  </TouchableOpacity>
                </View>
              )}

              {view === "week" ? (
                <View className="flex-row px-2 pb-3 pt-1">
                  {weekDays.map((day) => {
                    const key = format(day, "yyyy-MM-dd");
                    const isSelected = key === selectedDate;
                    const isToday = isSameDay(day, new Date());
                    const hasGames = gamesByDay.has(key);
                    return (
                      <TouchableOpacity
                        key={key}
                        onPress={() => handleDayPress({ dateString: key, day: day.getDate(), month: day.getMonth() + 1, year: day.getFullYear(), timestamp: day.getTime() })}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isSelected }}
                        accessibilityLabel={hasGames ? `${format(day, "EEEE, MMMM d")}, game scheduled` : format(day, "EEEE, MMMM d")}
                        className={cn(
                          "flex-1 items-center py-2 mx-0.5 border",
                          isSelected || hasGames ? "border-primary" : "border-transparent",
                        )}
                        style={
                          isSelected
                            ? { backgroundColor: colors.primary }
                            : hasGames
                              ? { backgroundColor: colors.primary50 }
                              : undefined
                        }
                      >
                        <EyebrowTight
                          tone="secondary"
                          style={isSelected ? { color: colors.txtInverse } : undefined}
                        >
                          {format(day, "EEE")}
                        </EyebrowTight>
                        <Body
                          tone={isSelected ? "inverse" : isToday ? "primary" : "secondary"}
                          className={cn("text-base mt-0.5", isToday && !isSelected ? "font-semibold" : "")}
                        >
                          {format(day, "d")}
                        </Body>
                        <View
                          className="w-2 h-2 rounded-full mt-1"
                          style={{
                            backgroundColor: hasGames
                              ? isSelected
                                ? colors.txtInverse
                                : colors.primary
                              : "transparent",
                          }}
                        />
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : (
                <Calendar
                  key={format(anchor, "yyyy-MM")}
                  current={format(anchor, "yyyy-MM-dd")}
                  theme={calendarTheme}
                  markingType="custom"
                  markedDates={markedDates}
                  onDayPress={handleDayPress}
                  enableSwipeMonths
                  onMonthChange={(month: DateData) => setAnchor(parseApiDate(month.dateString) ?? new Date())}
                />
              )}
            </View>

            <View className="px-5 py-4">
              <SectionLabel>
                {format(parseApiDate(selectedDate) ?? new Date(), "EEEE, MMMM d").toLowerCase()}
              </SectionLabel>

              {isLoading && !hasGames ? (
                <SkeletonRows rows={3} rowHeight={104} />
              ) : selectedGames.length === 0 ? (
                <EmptyState
                  icon="calendar-outline"
                  title="no games on this day"
                  subtitle="Pick another day, or expand to month view to find your games."
                  accent="muted"
                />
              ) : (
                selectedGames.map((game) => (
                  <GameCard
                    key={game.id}
                    game={game}
                    userTeamIds={userTeamIds}
                    onPress={() => router.push(`/games/${game.id}`)}
                    onPressIn={() => prefetchGameDetail(queryClient, game.id)}
                  />
                ))
              )}
            </View>

            <View className="px-5 pb-4">
              <SectionLabel>all games</SectionLabel>
              {recentFirst.length === 0 ? (
                <EmptyState
                  icon="calendar-outline"
                  title="no games yet"
                  subtitle="Games appear here once your team's schedule is posted on PADA.org."
                  accent="muted"
                />
              ) : null}
            </View>
          </>
        }
      />
    </SafeAreaView>
  );
}
