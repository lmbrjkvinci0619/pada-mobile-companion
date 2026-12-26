import React from "react";
import { View, TouchableOpacity } from "react-native";
import { useColors } from "@/lib/tokens";
import { cn } from "@/utils/cn";
import { getGameScoreDisplay, type ScoreTone } from "@/lib/gameScore";
import { Avatar } from "./Avatar";
import { EyebrowTight, TileTitle, Score, Meta } from "./Typography";
import type { Event } from "@/types";

interface TeamLineProps {
  name?: string;
  logoUrl?: string;
  score?: number;
  isUserTeam: boolean;
  scoreTone: ScoreTone;
}

function TeamLine({ name, logoUrl, score, isUserTeam, scoreTone }: TeamLineProps) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-2">
      <Avatar uri={logoUrl} name={name ?? "TBD"} size="xs" border={false} />
      <TileTitle
        tone={isUserTeam ? "primaryAccent" : "primary"}
        className="flex-1 text-sm"
        numberOfLines={1}
        style={isUserTeam ? { color: colors.primary } : undefined}
      >
        {name ?? "TBD"}
      </TileTitle>
      {score != null && (
        <Score tone={scoreTone} style={{ fontSize: 18, lineHeight: 20 }}>
          {score}
        </Score>
      )}
    </View>
  );
}

/**
 * Compact game card used wherever two games sit side by side. Shows both
 * team photos so a matchup is recognisable at a glance, and highlights the
 * signed-in player's team the same way the schedule and game detail do.
 */
export const GameTile = React.memo(function GameTile({
  game,
  onPress,
  onPressIn,
  className,
  eyebrow,
  meta,
  userTeamIds,
}: {
  game: Event;
  onPress: () => void;
  onPressIn?: () => void;
  className?: string;
  /** Date/time line shown above the teams. */
  eyebrow?: string;
  /** Venue or field line shown under the teams. */
  meta?: string;
  /** The signed-in player's teams, used to highlight their side. */
  userTeamIds?: ReadonlySet<string>;
}) {
  const colors = useColors();

  const homeName = game.teamName ?? game.score?.homeTeamName;
  const awayName = game.opponentName ?? game.score?.awayTeamName;

  const { isHomeUserTeam, isAwayUserTeam, homeScoreTone, awayScoreTone } = getGameScoreDisplay(
    game,
    userTeamIds,
  );

  return (
    <TouchableOpacity
      onPress={onPress}
      onPressIn={onPressIn}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={`${homeName ?? "Home"} versus ${awayName ?? "Away"}`}
      className={cn("border border-surface-border bg-surface p-3", className)}
      style={{ borderColor: colors.surfaceBorder }}
    >
      <EyebrowTight tone="secondary" numberOfLines={1} className="tracking-[0.14em]">
        {eyebrow ?? "game"}
      </EyebrowTight>

      <View className="mt-2 gap-2">
        <TeamLine
          name={homeName}
          logoUrl={game.homeTeamLogoUrl}
          score={game.score?.homeScore}
          isUserTeam={isHomeUserTeam}
          scoreTone={homeScoreTone}
        />
        <TeamLine
          name={awayName}
          logoUrl={game.awayTeamLogoUrl}
          score={game.score?.awayScore}
          isUserTeam={isAwayUserTeam}
          scoreTone={awayScoreTone}
        />
      </View>

      {(meta || game.fieldName) && (
        <Meta tone="muted" numberOfLines={1} className="mt-2">
          {meta ?? game.fieldName}
        </Meta>
      )}
    </TouchableOpacity>
  );
});
