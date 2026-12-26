import React, { useMemo, useState, useCallback } from "react";
import { View, FlatList, TouchableOpacity, ScrollView, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { RemoteImage } from "@/components/ui/RemoteImage";
import { formatApiDate, toLocalDateKey } from "@/lib/dateUtils";
import { useAuthStore } from "@/store/authStore";
import { useEvents, useRegisteredEventIds } from "@/hooks/useApi";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useColors } from "@/lib/tokens";
import { PageHeader } from "@/components/ui/Page";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { EyebrowTight, TileTitle, Subtitle } from "@/components/ui";
import { cn } from "@/utils/cn";
import { useMarkInteractive } from "@/lib/observability";
import { useScreenPerf } from "@/hooks/useScreenPerf";
import { refreshStale } from "@/lib/refresh";
import { queryKeys } from "@/lib/queryKeys";
import { prefetchEventDetail } from "@/lib/prefetch";
import { FreshnessPill } from "@/components/ui/FreshnessPill";
import { SkeletonRows } from "@/components/ui/Skeleton";
import type { Event } from "@/types";

function eventTypeLabel(event: Event): string {
  const raw = (event.rawType ?? event.type).trim().toLowerCase();
  if (raw === "other") return "event";
  return raw;
}

/**
 * Region quick filters. Tag data comes from the embedded `Tags` field; state
 * and city come from the embedded `Location`. Name matching catches leagues
 * PADA titles by area ("Philly Winter Open League") but tags sparsely.
 */
const AREA_FILTERS: Array<{ key: string; label: string; matches: (event: Event) => boolean }> = [
  {
    key: "philadelphia",
    label: "Philadelphia",
    matches: (event) =>
      !!event.tags?.includes("philly") ||
      /\bphilly\b|\bphly\b/i.test(event.title) ||
      event.location?.city?.trim().toLowerCase() === "philadelphia",
  },
  {
    key: "delaware",
    label: "Delaware",
    matches: (event) =>
      event.location?.state?.trim().toUpperCase() === "DE" || !!event.tags?.includes("delaware"),
  },
  {
    key: "south-jersey",
    label: "South Jersey",
    matches: (event) =>
      event.location?.state?.trim().toUpperCase() === "NJ" ||
      !!event.tags?.some((tag) => tag === "south-jersey" || tag === "sj" || tag === "regional"),
  },
  {
    key: "chester-county",
    label: "Chester County",
    matches: (event) =>
      !!event.tags?.some((tag) => tag === "chester-county" || tag === "ccu") ||
      /\bchester\b/i.test(event.title),
  },
];

function FilterChip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      className={cn(
        "px-3.5 py-2 border",
        active ? "bg-primary border-primary" : "bg-surface-raised border-surface-border",
      )}
    >
      <EyebrowTight tone={active ? "inverse" : "secondary"}>{label}</EyebrowTight>
    </TouchableOpacity>
  );
}

const EventRow = React.memo(function EventRow({
  event,
  isRegistered,
  onPress,
  onPressIn,
}: {
  event: Event;
  isRegistered: boolean;
  onPress: () => void;
  onPressIn?: () => void;
}) {
  const colors = useColors();
  const typeLabel = eventTypeLabel(event);
  const dateText = event.startDate
    ? event.endDate && event.endDate.slice(0, 10) !== event.startDate.slice(0, 10)
      ? `${formatApiDate(event.startDate, "MMM d", "")} - ${formatApiDate(event.endDate, "MMM d, yyyy", "")}`
      : formatApiDate(event.startDate, "MMM d, yyyy", "date tbd")
    : "date tbd";

  return (
    <TouchableOpacity
      onPress={onPress}
      onPressIn={onPressIn}
      activeOpacity={0.85}
      className="mb-3 border border-surface-border bg-surface"
      style={{ borderColor: colors.surfaceBorder }}
    >
      <View className="flex-row">
        <RemoteImage
          uri={event.imageUrl}
          style={{ width: 88, height: 88 }}
          contentFit="cover"
          accessibilityLabel={event.title}
          recyclingKey={event.id}
        />
        <View className="flex-1 p-3 justify-between">
          <View className="flex-row items-center justify-between gap-2">
            <EyebrowTight tone="primaryAccent" className="tracking-[0.14em]">
              {typeLabel}
            </EyebrowTight>
            {isRegistered && <Badge label="registered" variant="success" />}
          </View>
          <TileTitle tone="primary" className="text-sm mt-1" numberOfLines={2}>
            {event.title}
          </TileTitle>
          <Subtitle tone="secondary" className="mt-1" numberOfLines={1}>
            {dateText}
            {event.location?.name ? ` · ${event.location.name}` : ""}
          </Subtitle>
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default function EventsScreen() {
  useAuthRedirect();
  const colors = useColors();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();

  const [filterUpcoming, setFilterUpcoming] = useState(true);
  // "Registered only" defaults off — a brand-new account has no registrations,
  // and defaulting it on showed an empty list with no obvious explanation.
  const [filterRegistered, setFilterRegistered] = useState(false);
  // Leagues are what most people come here for, so default to them.
  const [selectedType, setSelectedType] = useState<string>("league");
  const [selectedArea, setSelectedArea] = useState<string>("all");
  const [refreshing, setRefreshing] = useState(false);

  const listOptions = useMemo(
    () => ({ start: "all" as const, orderBy: "date_desc" as const, perPage: 100 }),
    [],
  );
  const {
    data: allEvents = [],
    isLoading: allLoading,
    isFetching: allFetching,
    isStale: allStale,
    isError: allError,
    dataUpdatedAt,
  } = useEvents(listOptions);

  const registeredIds = useRegisteredEventIds(user?.id);

  const combinedEvents = useMemo(() => {
    const byId = new Map<string, Event>();
    for (const ev of allEvents) {
      if (ev.type !== "game") byId.set(ev.id, ev);
    }
    return Array.from(byId.values()).sort((a, b) =>
      (b.startDate ?? "").localeCompare(a.startDate ?? ""),
    );
  }, [allEvents]);

  const availableTypes = useMemo(() => {
    const set = new Set<string>();
    for (const ev of combinedEvents) {
      set.add(eventTypeLabel(ev));
    }
    return Array.from(set).sort();
  }, [combinedEvents]);

  const todayKey = toLocalDateKey();

  const filteredEvents = useMemo(() => {
    const areaFilter = AREA_FILTERS.find((area) => area.key === selectedArea);
    return combinedEvents.filter((ev) => {
      if (filterRegistered && !registeredIds.has(ev.id)) return false;
      if (areaFilter && !areaFilter.matches(ev)) return false;
      if (filterUpcoming) {
        const compareDate = (ev.endDate ?? ev.startDate ?? "").slice(0, 10);
        if (compareDate) {
          if (compareDate < todayKey) return false;
        } else if (ev.status !== "scheduled" && ev.status !== "in_progress") {
          return false;
        }
      }
      if (selectedType !== "all" && eventTypeLabel(ev) !== selectedType) return false;
      return true;
    });
  }, [combinedEvents, filterRegistered, filterUpcoming, registeredIds, selectedArea, selectedType, todayKey]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const prefixes: Array<readonly unknown[]> = [queryKeys.events.listFiltered(listOptions)];
      if (user?.id) prefixes.push(queryKeys.teams.byPerson(user.id, false));
      await refreshStale(queryClient, prefixes, { surface: "events" });
    } finally {
      setRefreshing(false);
    }
  }, [queryClient, listOptions, user?.id]);

  const isAllScope = !filterUpcoming && !filterRegistered;
  const isLoading = allLoading && combinedEvents.length === 0;
  useMarkInteractive(Boolean(user?.id) && !isLoading);
  useScreenPerf("/events", {
    hasCache: combinedEvents.length > 0,
    isFresh: combinedEvents.length > 0 && !allFetching && !allStale,
    interactive: !isLoading,
  });

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader title="PADA Events" subtitle="PADA.org" back={() => router.back()} />
      <LoaderBar visible={refreshing || (allFetching && combinedEvents.length > 0)} />
      <View className="px-5 pt-2">
        <FreshnessPill
          updatedAt={dataUpdatedAt}
          isFetching={allFetching && combinedEvents.length > 0}
          isError={allError && combinedEvents.length > 0}
        />
      </View>

      <View className="px-5 pt-3 pb-2 border-b border-surface-border bg-bg gap-2">
        <View className="flex-row flex-wrap gap-2">
          <FilterChip
            label="all"
            active={isAllScope}
            onPress={() => {
              setFilterUpcoming(false);
              setFilterRegistered(false);
            }}
          />
          <FilterChip
            label="upcoming"
            active={filterUpcoming}
            onPress={() => setFilterUpcoming((prev) => !prev)}
          />
          <FilterChip
            label="registered"
            active={filterRegistered}
            onPress={() => setFilterRegistered((prev) => !prev)}
          />
        </View>

        {availableTypes.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View className="flex-row gap-2 py-1">
              <FilterChip
                label="all types"
                active={selectedType === "all"}
                onPress={() => setSelectedType("all")}
              />
              {availableTypes.map((type) => (
                <FilterChip
                  key={type}
                  label={type}
                  active={selectedType === type}
                  onPress={() => setSelectedType(type)}
                />
              ))}
            </View>
          </ScrollView>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row gap-2 pb-1">
            <FilterChip
              label="all areas"
              active={selectedArea === "all"}
              onPress={() => setSelectedArea("all")}
            />
            {AREA_FILTERS.map((area) => (
              <FilterChip
                key={area.key}
                label={area.label}
                active={selectedArea === area.key}
                onPress={() => setSelectedArea(area.key)}
              />
            ))}
          </View>
        </ScrollView>
      </View>

      <FlatList
        data={filteredEvents}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <EventRow
            event={item}
            isRegistered={registeredIds.has(item.id)}
            onPress={() => router.push(`/events/${item.id}`)}
            onPressIn={() => prefetchEventDetail(queryClient, item.id)}
          />
        )}
        contentContainerClassName="px-5 pt-4 pb-8"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        removeClippedSubviews
        ListEmptyComponent={
          isLoading ? (
            <SkeletonRows rows={4} rowHeight={96} />
          ) : (
            <EmptyState
              icon="trophy-outline"
              title="no matching events"
              subtitle="Try adjusting your filters or check PADA.org for upcoming leagues and tournaments."
              accent="muted"
            />
          )
        }
      />
    </SafeAreaView>
  );
}
