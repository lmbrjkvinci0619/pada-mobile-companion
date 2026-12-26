import React, { useState, useEffect, useMemo } from "react";
import { View, TouchableOpacity, ScrollView, Alert } from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useEvent, useTeam, useMyTeamRole, useMyTeamRoles } from "@/hooks/useApi";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useQueryClient } from "@tanstack/react-query";
import {
  reportScore,
  updateScore,
  fetchGames,
  canUserReportTeamScores,
  canUserReportScoresWithRole,
} from "@/services/topscore";
import { withTeamRole } from "@/lib/roles";
import { invalidateCache } from "@/lib/apiClient";
import { queryKeys, queryPrefixes } from "@/lib/queryKeys";
import { useColors } from "@/lib/tokens";
import type { EventStatus } from "@/types";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { PageHeader, SectionLabel } from "@/components/ui/Page";
import { LoaderBar } from "@/components/ui/LoaderBar";
import { Title, EyebrowTight, Body, Label, Score } from "@/components/ui";

function ScoreAdjuster({
  teamName,
  score,
  onChange,
}: {
  teamName: string;
  score: number;
  onChange: (s: number) => void;
}) {
  const colors = useColors();
  return (
    <Card variant="raised" className="p-5 items-center flex-1">
      <EyebrowTight tone="secondary" className="text-center h-10" numberOfLines={2}>
        {teamName}
      </EyebrowTight>
      <Score tone="primary" className="my-4">{score}</Score>
      <View className="flex-row gap-3">
        <TouchableOpacity
          className="w-12 h-12 items-center justify-center border border-surface-border"
          style={{ backgroundColor: colors.surfaceOverlay }}
          onPress={() => onChange(Math.max(0, score - 1))}
          accessibilityRole="button"
          accessibilityLabel={`decrease ${teamName} score`}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          activeOpacity={0.85}
        >
          <Ionicons name="remove" size={24} color={colors.txtPrimary} />
        </TouchableOpacity>
        <TouchableOpacity
          className="w-12 h-12 items-center justify-center"
          style={{ backgroundColor: colors.primary }}
          onPress={() => onChange(score + 1)}
          accessibilityRole="button"
          accessibilityLabel={`increase ${teamName} score`}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          activeOpacity={0.85}
        >
          <Ionicons name="add" size={24} color={colors.txtInverse} />
        </TouchableOpacity>
      </View>
    </Card>
  );
}

export default function ReportScoreScreen() {
  useAuthRedirect();
  const colors = useColors();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ id: string; game?: string }>();
  const id = params.id;
  // `/events/<eventId>/report-score?game=<gameId>` arrives from a game detail
  // page and should report that exact game, not the first open one.
  const preselectedGameId = params.game ? String(params.game) : null;
  const { user } = useAuthStore();
  const {
    data: eventData,
    isLoading: isLoadingEvent,
    isError: isEventError,
  } = useEvent(id ?? "");
  const event = eventData ?? null;
  const eventTeamId = event?.teamId;
  const { data: team } = useTeam(eventTeamId ?? "");
  const myTeamRole = useMyTeamRole(eventTeamId);
  const authorizedTeam = team ? withTeamRole(team, myTeamRole) : team;
  const { data: myRoles } = useMyTeamRoles(user?.id);

  const [homeScore, setHomeScore] = useState(0);
  const [awayScore, setAwayScore] = useState(0);
  const [status, setStatus] = useState<EventStatus>("in_progress");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [gameId, setGameId] = useState<string | null>(null);
  const [eventGames, setEventGames] = useState<import("@/types").Event[]>([]);
  const [isLoadingGame, setIsLoadingGame] = useState(true);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [submissionOk, setSubmissionOk] = useState(false);

  useEffect(() => {
    if (!event) return;
    if (event.score) {
      setHomeScore(event.score.homeScore);
      setAwayScore(event.score.awayScore);
    }
    if (event.status === "completed" || event.status === "cancelled") setStatus(event.status);
    else if (event.status === "scheduled") setStatus("in_progress");
  }, [event]);

  useEffect(() => {
    let cancelled = false;
    async function loadGame() {
      if (!id) {
        setIsLoadingGame(false);
        return;
      }
      setIsLoadingGame(true);
      try {
        const games = await fetchGames({ eventId: id, perPage: 100 });
        if (cancelled) return;
        const list = games.data ?? [];
        setEventGames(list);
        const preselect = preselectedGameId
          ? list.find((g) => g.id === preselectedGameId)
          : undefined;
        if (preselect) {
          setGameId(preselect.id);
        } else {
          // Default to the most recent not-yet-final game when there are several.
          const open = list.find((g) => g.status !== "completed" && g.status !== "cancelled");
          setGameId((open ?? list[0])?.id ?? null);
        }
      } catch (err) {
        if (__DEV__) console.error("Failed to fetch game for score reporting:", err);
        if (!cancelled) setSubmissionError("Couldn't load the game for this event. Check your connection and try again.");
      } finally {
        if (!cancelled) setIsLoadingGame(false);
      }
    }
    loadGame();
    return () => { cancelled = true; };
  }, [id, preselectedGameId]);

  const selectedGame = useMemo(
    () => eventGames.find((g) => g.id === gameId) ?? null,
    [eventGames, gameId],
  );

  useEffect(() => {
    if (!selectedGame?.score) return;
    setHomeScore(selectedGame.score.homeScore);
    setAwayScore(selectedGame.score.awayScore);
  }, [selectedGame]);

  // A league event carries no team of its own, so authorize against the two
  // teams actually playing the selected game (roles come from the Supabase
  // mirror), falling back to the event-level team when present.
  const isAuthorized =
    canUserReportTeamScores(authorizedTeam, user) ||
    canUserReportScoresWithRole(
      selectedGame?.teamId ? myRoles?.[selectedGame.teamId] : undefined,
      user,
    ) ||
    canUserReportScoresWithRole(
      selectedGame?.opponentId ? myRoles?.[selectedGame.opponentId] : undefined,
      user,
    );

  const handleSubmit = async () => {
    if (!event || !gameId) return;
    if (!isAuthorized) {
      Alert.alert("Permission Required", "Only team captains (for this specific team) may report scores.");
      return;
    }
    if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore) || homeScore < 0 || awayScore < 0) {
      Alert.alert("Invalid Score", "Scores must be non-negative numbers.");
      return;
    }

    setIsSubmitting(true);
    setSubmissionError(null);
    setSubmissionOk(false);
    try {
      const hasExistingScore = !!(selectedGame?.score ?? event.score);
      const result = hasExistingScore
        ? await updateScore(gameId, homeScore, awayScore, false, status)
        : await reportScore(gameId, homeScore, awayScore, false, status);
      if (result?.success !== false) {
        // Score reporting invalidates exactly the affected queries (plan §6.6).
        invalidateCache("/api/events");
        invalidateCache("/api/games");
        const targets: Array<readonly unknown[]> = [
          queryKeys.games.byId(gameId),
          queryKeys.events.byId(id),
          queryPrefixes.games,
          queryPrefixes.personGames,
          queryPrefixes.eventStandings(id),
          queryPrefixes.eventBracket(id),
          queryPrefixes.homeBootstrap,
        ];
        for (const queryKey of targets) {
          void queryClient.invalidateQueries({ queryKey });
        }
        setSubmissionOk(true);
      } else {
        setSubmissionError("We couldn't submit the score. Please try again.");
      }
    } catch (err) {
      if (__DEV__) console.error("Failed to report score:", err);
      setSubmissionError("An unexpected error occurred. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoadingEvent) {
    return (
      <SafeAreaView className="flex-1 bg-bg">
        <PageHeader title="report score" back={() => router.back()} />
        <LoaderBar visible />
      </SafeAreaView>
    );
  }

  if (isEventError || !event) {
    return (
      <SafeAreaView className="flex-1 bg-bg justify-center items-center p-6">
        <Ionicons name="alert-circle-outline" size={64} color={colors.danger} />
        <Label tone="primary" className="text-xl mt-4 text-center">
          couldn't load event
        </Label>
        <Body tone="muted" className="mt-2 text-center">
          The event details failed to load. Check your connection and try again.
        </Body>
        <Button label="Go Back" variant="outline" className="mt-6" onPress={() => router.back()} />
      </SafeAreaView>
    );
  }

  if (isLoadingGame) {
    return (
      <SafeAreaView className="flex-1 bg-bg">
        <PageHeader title="report score" back={() => router.back()} />
        <LoaderBar visible />
        <View className="flex-1 items-center justify-center px-6">
          <Ionicons name="football-outline" size={48} color={colors.txtMuted} />
          <Body tone="muted" className="mt-3 text-center">
            loading game data
          </Body>
        </View>
      </SafeAreaView>
    );
  }

  if (!gameId) {
    return (
      <SafeAreaView className="flex-1 bg-bg justify-center items-center p-6">
        <Ionicons name="warning-outline" size={64} color={colors.txtSecondary} />
        <Label tone="primary" className="text-xl mt-4 text-center">
          {submissionError ? "couldn't load game" : "no game found"}
        </Label>
        <Body tone="muted" className="mt-2 text-center">
          {submissionError ?? "This event does not have a game to report scores for."}
        </Body>
        <Button label="Go Back" variant="primary" className="mt-6" onPress={() => router.back()} />
      </SafeAreaView>
    );
  }

  if (!isAuthorized) {
    return (
      <SafeAreaView className="flex-1 bg-bg items-center justify-center px-6" edges={["top", "bottom"]}>
        <Ionicons name="lock-closed" size={48} color={colors.danger} />
        <Label tone="primary" className="text-xl mt-4 text-center">
          permission required
        </Label>
        <Body tone="muted" className="text-center mt-2">
          Only the captain of this specific team (and authorized event coordinators or score reporters) may report scores.
        </Body>
        <Button label="Go Back" variant="outline" onPress={() => router.back()} className="mt-6" />
      </SafeAreaView>
    );
  }

  const homeTeamName = event.teamName || "Home";
  const awayTeamName = event.opponentName || "Away";

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <PageHeader
        title="report score"
        subtitle={event.title}
        back={() => router.back()}
        right={
          isSubmitting ? (
            <EyebrowTight tone="primaryAccent">saving…</EyebrowTight>
          ) : (
            <TouchableOpacity onPress={handleSubmit} disabled={isSubmitting}>
              <EyebrowTight tone="primaryAccent">save</EyebrowTight>
            </TouchableOpacity>
          )
        }
      />

      <ScrollView className="flex-1 px-5 pt-6" showsVerticalScrollIndicator={false}>
        {submissionOk && (
          <View
            className="border border-success p-4 mb-4 flex-row items-center gap-3"
            style={{ backgroundColor: colors.surface }}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            <Ionicons name="checkmark-circle" size={20} color={colors.success} />
            <Body tone="success" className="text-sm flex-1">
              score submitted
            </Body>
            <TouchableOpacity onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="back to event">
              <EyebrowTight style={{ color: colors.success }}>done</EyebrowTight>
            </TouchableOpacity>
          </View>
        )}
        {submissionError && (
          <View
            className="border border-danger p-4 mb-4 flex-row items-center gap-3"
            style={{ backgroundColor: colors.surface }}
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
          >
            <Ionicons name="alert-circle" size={20} color={colors.danger} />
            <Body tone="danger" className="text-sm flex-1">
              {submissionError}
            </Body>
          </View>
        )}
        {eventGames.length > 1 && (
          <>
            <SectionLabel>game</SectionLabel>
            <View className="mb-6 gap-2">
              {eventGames.map((g) => {
                const selected = g.id === gameId;
                const d = g.startDate ? new Date(g.startDate) : null;
                const dateLabel = d && !Number.isNaN(d.getTime())
                  ? d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                  : "";
                const label = [
                  g.opponentName ? `vs ${g.opponentName}` : `game ${g.gameNumber ?? g.id}`,
                  dateLabel,
                ].filter(Boolean).join(" · ");
                return (
                  <TouchableOpacity
                    key={g.id}
                    onPress={() => {
                      setGameId(g.id);
                      setSubmissionOk(false);
                      setSubmissionError(null);
                      setHomeScore(g.score?.homeScore ?? 0);
                      setAwayScore(g.score?.awayScore ?? 0);
                    }}
                    className={`px-4 py-3 border ${selected ? "border-primary bg-primary-50" : "border-surface-border"}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    activeOpacity={0.85}
                  >
                    <Label tone={selected ? "primaryAccent" : "primary"} className="text-xs">
                      {label}{g.status === "completed" ? " · final" : ""}
                    </Label>
                  </TouchableOpacity>
                );
              })}
            </View>
          </>
        )}

        <View className="flex-row gap-4 mb-8">
          <ScoreAdjuster teamName={homeTeamName} score={homeScore} onChange={setHomeScore} />
          <ScoreAdjuster teamName={awayTeamName} score={awayScore} onChange={setAwayScore} />
        </View>

        <SectionLabel>game status</SectionLabel>
        <Card variant="default" className="mb-8">
          <StatusOption label="In Progress" selected={status === "in_progress"} onPress={() => setStatus("in_progress")} />
          <StatusOption label="Completed (Final)" selected={status === "completed"} onPress={() => setStatus("completed")} />
          <StatusOption label="Cancelled" selected={status === "cancelled"} onPress={() => setStatus("cancelled")} last />
        </Card>

        <Button
          label={isSubmitting ? "Submitting..." : "Submit Score"}
          variant="success"
          onPress={handleSubmit}
          loading={isSubmitting}
          disabled={isSubmitting || submissionOk}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

function StatusOption({
  label,
  selected,
  onPress,
  last,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  last?: boolean;
}) {
  const colors = useColors();
  return (
    <TouchableOpacity
      className={`px-5 py-4 flex-row items-center justify-between ${last ? "" : "border-b border-surface-border"} ${selected ? "bg-primary-50" : ""}`}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      activeOpacity={0.85}
    >
      <Label tone={selected ? "primaryAccent" : "primary"}>{label}</Label>
      {selected && <Ionicons name="checkmark" size={20} color={colors.primary} />}
    </TouchableOpacity>
  );
}