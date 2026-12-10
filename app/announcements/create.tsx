import React, { useState, useEffect, useMemo } from "react";
import { View, TextInput, TouchableOpacity, ScrollView, Switch, ActivityIndicator, Alert, KeyboardAvoidingView, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "@/store/authStore";
import { useAuthRedirect } from "@/hooks/useAuthRedirect";
import { useColors } from "@/lib/tokens";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChipGroup } from "@/components/ui/ChipGroup";
import { PageHeader, SectionLabel, IconChip } from "@/components/ui/Page";
import { Body, Eyebrow, EyebrowTight, Title, TileTitle } from "@/components/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createAnnouncement } from "@/services/announcements";
import { fetchTeams, fetchEvents, fetchPersonEvents, fetchMyTeamRoles } from "@/services/topscore";
import { withTeamRoles } from "@/lib/roles";
import { formatPlayerName } from "@/lib/roster";
import {
  canCreateAnnouncement,
  canManageLeagueOrEvent,
  getManagedTeamIds,
  isOrgAdmin,
} from "@/lib/permissions";
import { AnnouncementTargetType, AnnouncementType, Team } from "@/types";

const TITLE_MAX_LENGTH = 100;
const CONTENT_MAX_LENGTH = 2000;

type ExpirationOption = {
  label: string;
  hours: number | null;
  description: string;
};

const EXPIRATION_OPTIONS: ExpirationOption[] = [
  { label: "1 Hour", hours: 1, description: "Quick updates" },
  { label: "24 Hours", hours: 24, description: "Single day" },
  { label: "3 Days", hours: 72, description: "Short term" },
  { label: "7 Days", hours: 168, description: "One week" },
  { label: "30 Days", hours: 720, description: "Long term" },
  { label: "Never", hours: null, description: "No expiry" },
];

function announcementAccent(type: AnnouncementType, colors: ReturnType<typeof useColors>) {
  switch (type) {
    case "pada_org":       return colors.purple;
    case "game":           return colors.warning;
    case "league_longterm":
    default:               return colors.secondary;
  }
}

const ANNOUNCEMENT_TYPE_OPTIONS: { type: AnnouncementType; label: string; description: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { type: "league_longterm", label: "League Update", description: "Long-term league announcements", icon: "trophy" },
  { type: "game", label: "Game Alert", description: "Game-specific updates", icon: "flash" },
  { type: "pada_org", label: "PADA Org", description: "Organization-wide announcements", icon: "business" },
];

const TARGET_OPTIONS: { type: AnnouncementTargetType; label: string; description: string; requiresLeagueAdmin: boolean }[] = [
  { type: "team", label: "Team Only", description: "Your team members", requiresLeagueAdmin: false },
  { type: "division", label: "Division", description: "All teams in a division", requiresLeagueAdmin: true },
  { type: "league", label: "League-wide", description: "All teams in a league", requiresLeagueAdmin: true },
];

const PADA_GLOBAL_TARGET_ID = "pada-global";

export default function CreateAnnouncementScreen() {
  useAuthRedirect();
  const colors = useColors();
  const { user } = useAuthStore();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [isUrgent, setIsUrgent] = useState(false);
  const [announcementType, setAnnouncementType] = useState<AnnouncementType>("league_longterm");
  const [targetType, setTargetType] = useState<AnnouncementTargetType>("team");
  const [targetId, setTargetId] = useState("");
  const [expirationHours, setExpirationHours] = useState<number | null>(168);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [teams, setTeams] = useState<Team[]>([]);
  const [isLoadingTeams, setIsLoadingTeams] = useState(true);
  const [showPreview, setShowPreview] = useState(false);
  const [divisionTargets, setDivisionTargets] = useState<{ id: string; name: string }[]>([]);
  const [leagueTargets, setLeagueTargets] = useState<{ id: string; name: string }[]>([]);

  const hasOrgAdmin = isOrgAdmin(user);
  const isLeagueAdmin = canManageLeagueOrEvent(user);
  const managedTeamIds = useMemo(() => getManagedTeamIds(teams, user?.id), [teams, user?.id]);
  const selectableTeams = useMemo(() => {
    if (isLeagueAdmin) return teams;
    // Users who manage no team may not post to arbitrary teams — empty list,
    // and the UI shows an explanation instead of silently widening access.
    return teams.filter((t) => managedTeamIds.has(t.id));
  }, [isLeagueAdmin, teams, managedTeamIds]);
  const canPost = canCreateAnnouncement(user, teams);

  useEffect(() => {
    if (user?.id) loadTargets(user.id);
    else setIsLoadingTeams(false);
  }, [user?.id]);

  useEffect(() => {
    if (targetType === "team" && selectableTeams.length > 0 && !selectableTeams.some((t) => t.id === targetId)) {
      setTargetId(selectableTeams[0].id);
    }
    if (targetType === "division" && divisionTargets.length > 0 && !divisionTargets.some((d) => d.id === targetId)) {
      setTargetId(divisionTargets[0].id);
    }
    if (targetType === "league") {
      if (leagueTargets.length > 0 && !leagueTargets.some((l) => l.id === targetId)) {
        setTargetId(leagueTargets[0].id);
      } else if (leagueTargets.length === 0 && !targetId) {
        setTargetId(PADA_GLOBAL_TARGET_ID);
      }
    }
  }, [targetType, selectableTeams, divisionTargets, leagueTargets, targetId]);

  useEffect(() => {
    if (!isLeagueAdmin && targetType !== "team") setTargetType("team");
  }, [isLeagueAdmin, targetType]);

  // PADA org announcements are org-wide by definition. Force the audience
  // instead of silently ignoring whatever team/division the user had picked.
  useEffect(() => {
    if (announcementType !== "pada_org") return;
    setTargetType("league");
    setTargetId(PADA_GLOBAL_TARGET_ID);
  }, [announcementType]);

  const loadTargets = async (personId: string) => {
    try {
      const [activeTeamsRes, currentEventsRes, myEvents, teamRoles] = await Promise.all([
        fetchTeams({ personId, active: true, perPage: 100 }),
        isLeagueAdmin ? fetchEvents({ start: "current", orderBy: "date_desc", perPage: 100 }) : Promise.resolve({ data: [] }),
        isLeagueAdmin ? fetchPersonEvents(personId, { start: "all", orderBy: "date_desc", perPage: 100 }) : Promise.resolve([]),
        fetchMyTeamRoles(personId).catch(() => ({})),
      ]);

      let teamList = withTeamRoles(activeTeamsRes.data, teamRoles);
      if (teamList.length === 0) {
        const allTeamsRes = await fetchTeams({ personId, perPage: 100 });
        teamList = withTeamRoles(allTeamsRes.data, teamRoles);
      }
      setTeams(teamList);

      const divs = new Map<string, { id: string; name: string }>();
      for (const t of teamList) {
        if (t.division && !divs.has(t.division)) divs.set(t.division, { id: t.division, name: t.division });
      }

      const leagues = new Map<string, { id: string; name: string }>();
      if (hasOrgAdmin) {
        leagues.set(PADA_GLOBAL_TARGET_ID, { id: PADA_GLOBAL_TARGET_ID, name: "All PADA (Global)" });
      }
      for (const ev of [...currentEventsRes.data, ...myEvents]) {
        if (ev.type === "game") continue;
        for (const division of ev.divisions ?? (ev.division ? [ev.division] : [])) {
          if (!divs.has(division)) {
            divs.set(division, { id: division, name: division });
          }
        }
        if (!leagues.has(ev.id)) {
          leagues.set(ev.id, { id: ev.id, name: ev.title });
        }
      }
      if (leagues.size === 0 && isLeagueAdmin) {
        leagues.set(PADA_GLOBAL_TARGET_ID, { id: PADA_GLOBAL_TARGET_ID, name: "All PADA (Global)" });
      }

      setDivisionTargets(Array.from(divs.values()));
      const leagueList = Array.from(leagues.values());
      setLeagueTargets(leagueList);

      if (targetType === "team" && teamList.length > 0 && !targetId) {
        setTargetId(teamList[0].id);
      } else if (isLeagueAdmin && targetType === "league" && !targetId && leagueList.length > 0) {
        setTargetId(leagueList[0].id);
      }
    } catch (err) {
      if (__DEV__) console.error("Error loading announcement targets:", err);
    } finally {
      setIsLoadingTeams(false);
    }
  };

  const calculateExpiresAt = (hours: number | null): string | undefined => {
    if (hours === null) return undefined;
    const date = new Date();
    date.setHours(date.getHours() + hours);
    return date.toISOString();
  };

  const selectedTeam = useMemo(() => (targetType === "team" ? teams.find((t) => t.id === targetId) : undefined), [teams, targetId, targetType]);

  const getAvailableTargetOptions = () => (isLeagueAdmin ? TARGET_OPTIONS : TARGET_OPTIONS.filter((opt) => !opt.requiresLeagueAdmin));

  const validateForm = (): string | null => {
    if (!title.trim()) return "Please enter a title";
    if (!content.trim()) return "Please enter a message";
    if (title.length > TITLE_MAX_LENGTH) return `Title must be ${TITLE_MAX_LENGTH} characters or fewer (currently ${title.length}).`;
    if (content.length > CONTENT_MAX_LENGTH) return `Message must be ${CONTENT_MAX_LENGTH} characters or fewer (currently ${content.length}).`;
    if (targetType === "team" && !targetId) return "Please select a team";
    if (targetType === "league" && isLeagueAdmin) {
      if (!targetId) {
        if (leagueTargets.length === 0) return null;
        return "Please select a league";
      }
      const profile = leagueTargets.find((l) => l.id === targetId);
      if (!profile && targetId !== PADA_GLOBAL_TARGET_ID) return "Selected league is invalid";
    }
    if (targetType === "division" && isLeagueAdmin) {
      if (!targetId) return "Please select a division";
      const profile = divisionTargets.find((d) => d.id === targetId);
      if (!profile) return "Selected division is invalid";
    }
    if (announcementType === "pada_org" && !hasOrgAdmin) return "Only PADA organization admins can create PADA org announcements";
    return null;
  };

  const handlePost = async () => {
    const error = validateForm();
    if (error) { Alert.alert("Validation Error", error); return; }
    Alert.alert("Post Announcement", "Are you sure you want to post this announcement?", [
      { text: "Cancel", style: "cancel" },
      { text: "Post", onPress: async () => { await submitAnnouncement(); } },
    ]);
  };

  const submitAnnouncement = async () => {
    if (!user) { Alert.alert("Error", "You must be logged in to post announcements"); return; }
    setIsSubmitting(true);
    const finalTargetId = targetType === "league" ? (targetId || PADA_GLOBAL_TARGET_ID) : targetId;
    const success = await createAnnouncement({
      authorId: user.id,
      authorName: formatPlayerName(`${user.firstName} ${user.lastName}`),
      authorRole: isLeagueAdmin ? "league_admin" : "team_captain",
      targetType,
      targetId: finalTargetId,
      title: title.trim(),
      content: content.trim(),
      isUrgent,
      announcementType,
      expiresAt: calculateExpiresAt(expirationHours),
    });
    setIsSubmitting(false);
    if (success) {
      queryClient.invalidateQueries({ queryKey: ["announcements"] });
      Alert.alert("Success", "Announcement posted!", [{ text: "OK", onPress: () => router.back() }]);
    } else {
      Alert.alert("Error", "Failed to post announcement. Please try again.");
    }
  };

  const titleCharCount = title.length;
  const contentCharCount = content.length;
  const isTitleOverLimit = titleCharCount > TITLE_MAX_LENGTH;
  const isContentOverLimit = contentCharCount > CONTENT_MAX_LENGTH;
  const canSubmit = !isTitleOverLimit && !isContentOverLimit && title.trim() && content.trim() && (targetType !== "team" || targetId);

  if (isLoadingTeams) {
    return (
      <SafeAreaView className="flex-1 bg-bg items-center justify-center px-6">
        <ActivityIndicator size="large" color={colors.primary} />
      </SafeAreaView>
    );
  }

  if (!canPost) {
    return (
      <SafeAreaView className="flex-1 bg-bg items-center justify-center px-6">
        <Ionicons name="lock-closed" size={48} color={colors.danger} />
        <EyebrowTight tone="primary" className="mt-4 text-center">
          permission required
        </EyebrowTight>
        <Body tone="muted" className="text-center mt-2">
          Only team captains and league admins can create announcements.
        </Body>
        <Button label="Go Back" variant="outline" onPress={() => router.back()} className="mt-6" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg" edges={["top", "bottom"]}>
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <PageHeader
          title="new announcement"
          subtitle="post to your audience"
          back={() => router.back()}
          right={
            <View className="flex-row items-center gap-3">
              <TouchableOpacity
                onPress={() => setShowPreview((p) => !p)} disabled={isSubmitting} className="w-10 h-10 items-center justify-center bg-surface border border-surface-border"
                accessibilityRole="button"
                accessibilityLabel={showPreview ? "hide preview" : "show preview"}
              >
                <Ionicons name={showPreview ? "eye-off" : "eye"} size={20} color={colors.txtPrimary} />
              </TouchableOpacity>
              {isSubmitting ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Button
                  label="Post"
                  size="sm"
                  variant={canSubmit ? "primary" : "secondary"}
                  onPress={handlePost}
                  disabled={!canSubmit}
                />
              )}
            </View>
          }
        />

        <ScrollView className="flex-1 px-5 pt-4" keyboardShouldPersistTaps="handled">
          {showPreview && (
            <View className="p-4 mb-6" style={{ backgroundColor: colors.primary }}>
              <EyebrowTight style={{ color: colors.txtInverse }}>preview</EyebrowTight>
              <Title style={{ color: colors.txtInverse }} size="md" className="mt-1">
                {(title || "untitled").toLowerCase()}
              </Title>
              <Body style={{ color: colors.txtInverse }} className="text-sm mt-2">
                {content || "No content"}
              </Body>
              <View className="flex-row items-center gap-4 mt-3">
                <EyebrowTight style={{ color: colors.txtInverse }}>
                  {targetType === "team" && selectedTeam ? selectedTeam.name : targetType === "division" ? "division-wide" : "league-wide"}
                </EyebrowTight>
                <EyebrowTight style={{ color: colors.txtInverse }}>
                  {expirationHours === null ? "never expires" : `expires in ${expirationHours}h`}
                </EyebrowTight>
              </View>
            </View>
          )}

          <View className="mb-6">
            <View className="flex-row items-center justify-between mb-2">
              <Eyebrow tone="secondary">Title</Eyebrow>
              <EyebrowTight tone={isTitleOverLimit ? "danger" : "muted"}>
                {titleCharCount}/{TITLE_MAX_LENGTH}
              </EyebrowTight>
            </View>
            <TextInput
              className={`bg-surface-raised border text-txt-primary text-sm px-4 py-3 ${isTitleOverLimit ? "border-danger" : "border-surface-border"}`}
              placeholder="Enter announcement title..."
              placeholderTextColor="#8A8A8A"
              value={title}
              onChangeText={setTitle}
              editable={!isSubmitting}
              maxLength={TITLE_MAX_LENGTH + 20}
            />
          </View>

          <View className="mb-6">
            <View className="flex-row items-center justify-between mb-2">
              <Eyebrow tone="secondary">Message</Eyebrow>
              <EyebrowTight tone={isContentOverLimit ? "danger" : "muted"}>
                {contentCharCount}/{CONTENT_MAX_LENGTH}
              </EyebrowTight>
            </View>
            <TextInput
              className={`bg-surface-raised border text-txt-primary text-sm px-4 py-3 min-h-[150px] ${isContentOverLimit ? "border-danger" : "border-surface-border"}`}
              placeholder="Write your announcement message..."
              placeholderTextColor="#8A8A8A"
              value={content}
              onChangeText={setContent}
              multiline
              textAlignVertical="top"
              editable={!isSubmitting}
              maxLength={CONTENT_MAX_LENGTH + 100}
            />
          </View>

          <SectionLabel>announcement type</SectionLabel>
          <View className="gap-3 mb-6">
            {ANNOUNCEMENT_TYPE_OPTIONS.map((option) => {
              const isDisabled = option.type === "pada_org" && !hasOrgAdmin;
              const isSelected = announcementType === option.type;
              const accent = announcementAccent(option.type, colors);
              return (
                <TouchableOpacity
                  key={option.type}
                  className={isDisabled ? "opacity-50" : undefined}
                  style={isSelected ? { backgroundColor: colors.primary50 } : undefined}
                  onPress={() => !isDisabled && setAnnouncementType(option.type)}
                  disabled={isSubmitting || isDisabled}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected, disabled: isDisabled }}
                  activeOpacity={0.85}
                >
                  <Card variant="raised">
                    <View className="flex-row items-center p-4">
                      <IconChip name={option.icon} color={accent} />
                      <View className="flex-1 ml-3">
                        <View className="flex-row items-center gap-2">
                          <TileTitle
                            tone="primary"
                            className="text-sm"
                            style={isSelected ? { color: accent } : undefined}
                          >
                            {option.label}
                          </TileTitle>
                          {isDisabled && (
                            <View className="bg-surface-overlay border border-surface-border px-2 py-0.5">
                              <EyebrowTight tone="muted">admin only</EyebrowTight>
                            </View>
                          )}
                        </View>
                        <Body tone="muted" className="text-xs mt-1">
                          {option.description}
                        </Body>
                      </View>
                      {isSelected && <Ionicons name="checkmark-circle" size={22} color={accent} />}
                    </View>
                  </Card>
                </TouchableOpacity>
              );
            })}
          </View>

          <SectionLabel>audience</SectionLabel>
          {announcementType === "pada_org" ? (
            <Card variant="default" className="mb-6">
              <View className="flex-row items-center gap-3 p-4">
                <Ionicons name="globe-outline" size={20} color={colors.primary} />
                <View className="flex-1">
                  <TileTitle tone="primary" className="text-sm">
                    All PADA members
                  </TileTitle>
                  <Body tone="muted" className="text-xs mt-1">
                    Organization announcements always reach everyone with the app.
                  </Body>
                </View>
              </View>
            </Card>
          ) : (
            <View className="gap-3 mb-6">
              {getAvailableTargetOptions().map((option) => {
                const isSelected = targetType === option.type;
                return (
                  <TouchableOpacity
                    key={option.type}
                    onPress={() => setTargetType(option.type)}
                    disabled={isSubmitting}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: isSelected }}
                    activeOpacity={0.85}
                  >
                    <Card variant={isSelected ? "default" : "raised"} className={isSelected ? "bg-primary-50" : undefined}>
                      <View className="flex-row items-center p-4">
                        <View className="flex-1">
                          <TileTitle tone={isSelected ? "primaryAccent" : "primary"} className="text-sm">
                            {option.label}
                          </TileTitle>
                          <Body tone="muted" className="text-xs mt-1">
                            {option.description}
                          </Body>
                        </View>
                        {isSelected && <Ionicons name="checkmark-circle" size={22} color={colors.primary} />}
                      </View>
                    </Card>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {targetType === "team" && (
            <View className="mb-6">
              <SectionLabel>select team</SectionLabel>
              {isLoadingTeams ? (
                <View className="items-center py-6 flex-row justify-center gap-3">
                  <View className="h-px w-8 bg-primary" />
                  <EyebrowTight tone="secondary" className="tracking-[0.2em]">loading teams</EyebrowTight>
                  <View className="h-px w-8 bg-primary" />
                </View>
              ) : selectableTeams.length === 0 ? (
                <Card variant="default">
                  <View className="p-6 items-center">
                    <Ionicons name="people-outline" size={32} color={colors.txtMuted} />
                    <Body tone="muted" className="text-sm mt-2 text-center">
                      You don't manage any teams yet. Only captains and coaches can post team announcements.
                    </Body>
                  </View>
                </Card>
              ) : (
                <ChipGroup
                  layout="scroll"
                  options={selectableTeams.map((t) => ({ key: t.id, label: t.name }))}
                  value={targetId}
                  onChange={setTargetId}
                  accessibilityLabel="team"
                />
              )}
            </View>
          )}

          {targetType === "league" && leagueTargets.length > 0 && (
            <View className="mb-6">
              <SectionLabel>select league / event</SectionLabel>
              <ChipGroup
                layout="scroll"
                options={leagueTargets.map((l) => ({ key: l.id, label: l.name }))}
                value={targetId}
                onChange={setTargetId}
                accessibilityLabel="league"
              />
            </View>
          )}

          {targetType === "division" && (
            <View className="mb-6">
              <SectionLabel>select division</SectionLabel>
              {divisionTargets.length === 0 ? (
                <Card variant="default">
                  <View className="p-6 items-center">
                    <Body tone="muted" className="text-sm">
                      No divisions available
                    </Body>
                  </View>
                </Card>
              ) : (
                <ChipGroup
                  layout="scroll"
                  options={divisionTargets.map((d) => ({ key: d.id, label: d.name }))}
                  value={targetId}
                  onChange={setTargetId}
                  accessibilityLabel="division"
                />
              )}
            </View>
          )}

          <SectionLabel>expiration</SectionLabel>
          <ChipGroup
            className="mb-6"
            options={EXPIRATION_OPTIONS.map((o) => ({
              key: String(o.hours ?? "never"),
              label: o.label,
              description: o.description,
            }))}
            value={String(expirationHours ?? "never")}
            onChange={(k) => setExpirationHours(k === "never" ? null : Number(k))}
            accessibilityLabel="expiration"
          />

          <View
            className={`p-4 mb-8 border ${isUrgent ? "border-danger" : "border-surface-border"}`}
            style={{ backgroundColor: colors.surface }}
          >
            <View className="flex-row items-center justify-between">
              <View className="flex-1 mr-4">
                <View className="flex-row items-center gap-2">
                  <Ionicons name="warning" size={18} color={isUrgent ? colors.danger : colors.txtSecondary} />
                  <TileTitle tone={isUrgent ? "danger" : "primary"} className="text-sm">
                    mark as urgent
                  </TileTitle>
                </View>
                <Body tone="muted" className="text-xs mt-1">
                  Send immediate push notification. Use only for cancellations or emergencies.
                </Body>
              </View>
              <Switch
                value={isUrgent}
                onValueChange={setIsUrgent}
                trackColor={{ false: colors.surfaceBorder, true: colors.danger }}
                thumbColor={colors.surfaceRaised}
                disabled={isSubmitting}
                accessibilityLabel="mark announcement as urgent"
              />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}