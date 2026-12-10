import type {
  User,
  Team,
  Event,
  Location,
  TeamMember,
  TeamStanding,
  EventStandings,
  EventAttendance,
  AttendanceRecord,
  ScheduleExport,
  Practice,
  Waiver,
  Family,
  FamilyMember,
  Membership,
  AppNotification,
  Poll,
  PollOption,
  MailMessage,
  Bracket,
  BracketRound,
  BracketGame,
  BracketType,
  GameAppearance,
} from "@/types";
import type {
  ApiPerson,
  ApiTeam,  ApiEvent,
  ApiGame,
  ApiGameAppearance,
  ApiRosterMember,
  ApiStandingEntry,
  ApiStandings,
  ApiAttendance,
  ApiAttendanceRecord,
  ApiSchedule,
  ApiPractice,
  ApiWaiver,
  ApiFamily,
  ApiFamilyMember,
  ApiMembership,
  ApiNotification,
  ApiPoll,
  ApiPollOption,
  ApiMailMessage,
  ApiEventBracket,
  ApiBracketRound,
  ApiBracketGame,
  ApiLocation,
  ApiField,
  ApiDivision,
  ApiTag,
} from "@/types/api";
import { normalizeUserRole, resolveTeamRole } from "@/lib/roles";
import { formatPlayerName } from "@/lib/roster";

/**
 * TopScore returns size-keyed image maps (`20`, `40`, `200`, `280`, `370`).
 * Prefer the largest size that still exists so retina screens stay crisp.
 */
const IMAGE_SIZE_ORDER = ["370", "280", "200", "40", "20"];

export function pickImageUrl(images: Record<string, string> | undefined | null): string | undefined {
  if (!images) return undefined;
  for (const size of IMAGE_SIZE_ORDER) {
    const url = images[size];
    if (url) return url;
  }
  const first = Object.values(images).find(Boolean);
  return first ?? undefined;
}

export function mapPerson(data: ApiPerson): User {
  const sitePermission = data.site_permission ?? data.site_permissions?.[0];
  const orgPermissions = data.org_permissions ?? [];
  const sitePermissions = data.site_permissions ?? (data.site_permission ? [data.site_permission] : []);

  // TopScore does not expose named permissions through the API. It does expose
  // whether the person may use the site's editing features, which is the only
  // server-side signal available for site-edit capability.
  const canEditSite =
    data.is_desktop_edit_enabled === true || data.is_mobile_edit_enabled === true;

  const isSiteEditor = canEditSite || sitePermissions.includes("editor");
  const isScoreReporter = sitePermissions.includes("score_reporter");
  // Editing site content is not the same as running leagues. Coordinators are
  // resolved by the `user-capabilities` edge function (app_roles) and merged
  // onto the profile after login; only an explicit permission counts here.
  const isCoordinator = sitePermissions.includes("coordinator");
  const isLiteAdmin = sitePermissions.includes("lite_admin");
  const isAdmin =
    sitePermissions.includes("admin") ||
    data.is_admin === true;
  const isTrustedAdmin =
    sitePermissions.includes("trusted_admin") ||
    orgPermissions.includes("trusted_admin");

  return {
    id: String(data.person_id ?? data.id ?? ""),
    firstName: formatPlayerName(data.first_name ?? ""),
    lastName: formatPlayerName(data.last_name ?? ""),
    email: data.email ?? data.email_address ?? "",
    avatarUrl: data.avatar_url ?? data.profile_picture ?? pickImageUrl(data.images),
    role: normalizeUserRole(data.role) ?? "player",
    phone: data.phone ?? data.phone_number,
    isYouth: data.is_youth,
    dateOfBirth: data.date_of_birth,
    gender: data.gender,
    city: data.city,
    state: data.state,
    zip: data.zip,
    about: data.about,
    address: data.address,
    emergencyContact: data.emergency_contact,
    familyId: data.family_id != null ? String(data.family_id) : undefined,
    sitePermission: sitePermission,
    sitePermissions: sitePermissions.length > 0 ? sitePermissions : undefined,
    orgPermissions: orgPermissions.length > 0 ? orgPermissions : undefined,
    isSiteEditor,
    isScoreReporter,
    isCoordinator,
    isLiteAdmin,
    isAdmin,
    isTrustedAdmin,
    organizationId: data.organization_id,
    organizationName: data.organization_name,
    status: data.status,
    createdAt: data.created_at,
    lastLogin: data.last_login,
  };
}

export function mapLocation(data: ApiLocation | null | undefined): Location | undefined {
  if (!data) return undefined;
  if (data.id == null) {
    if (__DEV__) console.warn("Location missing id:", data);
    return undefined;
  }
  const address = [data.address ?? data.address_1, data.address_2]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(", ");
  return {
    id: String(data.id),
    name: data.name ?? data.formatted_address ?? "",
    address: address || (data.formatted_address ?? ""),
    city: data.city ?? data.locality ?? "",
    state: data.state ?? data.region ?? undefined,
    zip: toOptionalString(data.zip ?? data.postal_code),
    latitude: data.latitude,
    longitude: data.longitude,
    fieldCount: data.field_count,
    notes: data.notes,
    isIndoor: data.is_indoor,
  };
}

function toFiniteNumber(val: number | string | null | undefined): number | undefined {
  if (val == null || val === "") return undefined;
  const num = typeof val === "number" ? val : Number(val);
  return Number.isFinite(num) ? num : undefined;
}

/** TopScore sends some location parts (e.g. postal_code) as numbers. */
function toOptionalString(val: string | number | null | undefined): string | undefined {
  if (val == null || val === "") return undefined;
  return String(val);
}

export function mapFieldLocation(data: ApiField | null | undefined): Location | undefined {
  if (!data) return undefined;
  const embedded = mapLocation(data.location ?? data.Location);
  const directAddress = [
    data.address ?? data.address_1 ?? data.street,
    data.address_2,
  ]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(", ");
  const latitude = embedded?.latitude ?? toFiniteNumber(data.latitude ?? data.lat);
  const longitude = embedded?.longitude ?? toFiniteNumber(data.longitude ?? data.lng);

  return {
    id: String(data.id),
    name: data.name ?? data.field_name ?? embedded?.name ?? "",
    address: directAddress || embedded?.address || data.formatted_address || "",
    city: data.city ?? data.locality ?? embedded?.city ?? "",
    state: data.state ?? data.region ?? embedded?.state ?? undefined,
    zip: toOptionalString(data.zip ?? data.postal_code) ?? embedded?.zip,
    latitude,
    longitude,
    notes: data.notes ?? embedded?.notes,
  };
}

export function mapScore(data: ApiEvent["score"]): Event["score"] {
  if (data == null) return undefined;
  return {
    homeTeamName: data.home_team_name ?? "",
    awayTeamName: data.away_team_name ?? "",
    homeScore: data.home_score ?? 0,
    awayScore: data.away_score ?? 0,
    reportedAt: data.reported_at,
    reportedBy: data.reported_by,
    isOvertime: data.is_overtime,
    isFinal: data.is_final,
  };
}

const VALID_EVENT_TYPES: Event["type"][] = ["game", "practice", "tournament", "other"];
const VALID_EVENT_STATUSES: Event["status"][] = ["scheduled", "in_progress", "completed", "cancelled", "postponed"];

// TopScore event types that have no closer match in the app's domain model.
const TOPSCORE_EVENT_TYPES = new Set([
  "administrative",
  "camp",
  "day camp",
  "class",
  "clinic",
  "coaching",
  "competition",
  "hat tournament",
  "function",
  "league",
  "meet",
  "pickup",
  "race",
  "season",
  "training",
  "tryout",
]);

function mapEventType(type: string | undefined): Event["type"] {
  if (!type) {
    return "other";
  }
  if (VALID_EVENT_TYPES.includes(type as Event["type"])) {
    return type as Event["type"];
  }
  if (TOPSCORE_EVENT_TYPES.has(type)) {
    return "other";
  }
  if (__DEV__) console.warn(`Unknown event type "${type}" from TopScore API. Defaulting to "other". Known types: ${VALID_EVENT_TYPES.join(", ")}`);
  return "other";
}

function mapEventStatus(status: string | undefined): Event["status"] {
  if (!status) {
    return "scheduled";
  }
  if (VALID_EVENT_STATUSES.includes(status as Event["status"])) {
    return status as Event["status"];
  }
  if (status === "active" || status === "happening" || status === "registering") {
    return "scheduled";
  }
  if (__DEV__) console.warn(`Unknown event status "${status}" from TopScore API. Defaulting to "scheduled". Known statuses: ${VALID_EVENT_STATUSES.join(", ")}`);
  return "scheduled";
}

function toLocalTimestamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.includes(" ") ? value.replace(" ", "T") : value;
}

const GAME_STATUS_MAP: Record<string, Event["status"]> = {
  teams_not_set: "scheduled",
  scheduled: "scheduled",
  in_progress: "in_progress",
  has_outcome: "completed",
};

function mapGameStatus(data: ApiGame): Event["status"] {
  if (data.status && GAME_STATUS_MAP[data.status]) return GAME_STATUS_MAP[data.status];
  if (data.is_played) return "completed";
  return "scheduled";
}

function mapGameLocation(data: ApiGame): Location | undefined {
  const explicit = mapLocation(data.location ?? data.Location);
  if (explicit) return explicit;
  if (data.field_name || data.field_number != null) {
    return {
      id: data.field_id != null ? String(data.field_id) : "field",
      name: data.field_name ?? `Field ${data.field_number}`,
      address: "",
      city: "",
    };
  }
  return undefined;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The division labels attached to an event.
 *
 * TopScore exposes divisions only through the embedded `fields[]=Divisions`
 * field, which is always an array. Older payloads expose a flat
 * `division`/`division_name` string instead, so both are supported.
 */
export function mapDivisionNames(
  data: Pick<ApiEvent, "division" | "division_name" | "Divisions">
): string[] {
  const embedded = data.Divisions;
  const divisions: ApiDivision[] = embedded
    ? Array.isArray(embedded)
      ? embedded
      : [embedded]
    : [];

  const names = divisions
    .map((division) => division?.name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);

  if (names.length > 0) return names;
  if (data.division) return [data.division];
  if (data.division_name) return [data.division_name];
  return [];
}

export function mapTagNames(data: Pick<ApiEvent, "Tags">): string[] {
  const embedded = data.Tags;
  const tags: ApiTag[] = embedded
    ? Array.isArray(embedded)
      ? embedded
      : [embedded]
    : [];
  return tags
    .map((tag) => tag?.name?.trim().toLowerCase())
    .filter((name): name is string => !!name);
}

export function mapEvent(data: ApiEvent): Event {
  const title = data.name ?? data.title;
  const fallbackTitle = data.team_name && data.opponent_name
    ? `${data.team_name} vs ${data.opponent_name}`
    : data.team_name
      ? data.team_name
      : data.opponent_name
        ? data.opponent_name
        : "Untitled Event";
  const divisions = mapDivisionNames(data);

  return {
    id: String(data.id),
    type: mapEventType(data.type),
    rawType: data.type?.trim() || undefined,
    status: mapEventStatus(data.status),
    title: title ?? fallbackTitle,
    startDate: toLocalTimestamp(data.start_date ?? data.start),
    endDate: toLocalTimestamp(data.end_date ?? data.end),
    slug: data.slug,
    eventName: data.name,
    teamId: data.team_id != null ? String(data.team_id) : undefined,
    teamName: data.team_name,
    opponentId: data.opponent_id != null ? String(data.opponent_id) : undefined,
    opponentName: data.opponent_name,
    location: mapLocation(data.location ?? data.Location),
    notes:
      data.notes ??
      (data.description
        ? stripHtml(data.description)
        : data.summary
          ? stripHtml(data.summary)
          : undefined),
    attendance: data.attendance,
    score: mapScore(data.score),
    isHome: data.is_home,
    bracketName: data.bracket_name,
    poolName: data.pool_name,
    roundNumber: data.round_number,
    gameNumber: data.game_number,
    division: divisions[0],
    divisions,
    tags: mapTagNames(data),
    registrationOpens: toLocalTimestamp(data.reg_open ?? undefined),
    registrationCloses: toLocalTimestamp(data.reg_close ?? undefined),
    imageUrl: pickImageUrl(data.images),
  };
}

export function mapGame(data: ApiGame): Event {
  const homeName = data.home_team_description ?? data.home_team_name;
  const awayName = data.away_team_description ?? data.away_team_name;
  const fallbackTitle = homeName && awayName
    ? `${homeName} vs ${awayName}`
    : homeName
      ? homeName
      : awayName
        ? awayName
        : "Untitled Game";

  const score = (data.home_score != null || data.away_score != null)
    ? {
        homeTeamName: homeName ?? "",
        awayTeamName: awayName ?? "",
        homeScore: data.home_score ?? 0,
        awayScore: data.away_score ?? 0,
        isOvertime: data.is_overtime,
        isFinal: data.is_final,
      }
    : undefined;

  const start =
    data.start_datetime_tz ??
    (data.start_date && data.start_time ? `${data.start_date} ${data.start_time}` : data.start_date) ??
    data.scheduled_date;

  const location = mapGameLocation(data);

  return {
    id: String(data.id),
    type: "game",
    status: mapGameStatus(data),
    title: fallbackTitle,
    startDate: toLocalTimestamp(start),
    endDate: toLocalTimestamp(data.end_datetime_tz),
    eventName: data.event_name,
    eventId: data.event_id != null ? String(data.event_id) : undefined,
    fieldName: data.field_name ?? location?.name,
    teamId: data.home_team_id != null ? String(data.home_team_id) : undefined,
    teamName: homeName,
    opponentId: data.away_team_id != null ? String(data.away_team_id) : undefined,
    opponentName: awayName,
    location,
    notes: data.notes,
    score: score,
    isHome: undefined,
    bracketName: data.bracket_name,
    poolName: data.pool_name,
    roundNumber: data.round_number,
    gameNumber: data.game_number,
    division: data.division,
    homeTeamLogoUrl: pickImageUrl(data.HomeTeam?.images),
    awayTeamLogoUrl: pickImageUrl(data.AwayTeam?.images),
  };
}

export function mapGameAppearance(data: ApiGameAppearance): GameAppearance {
  let status: GameAppearance["status"] = "declined";
  if (data.is_attending === 1 || data.is_attending === "1" || data.is_attending === "attending") {
    status = "attending";
  } else if (
    data.is_attending === 2 ||
    data.is_attending === "2" ||
    data.is_attending === "maybe" ||
    data.status === "maybe"
  ) {
    status = "maybe";
  }
  return {
    personId: String(data.person_id),
    isAttending: status === "attending",
    status,
  };
}

export function mapRosterMember(m: ApiRosterMember | ApiPerson): TeamMember {
  const person: ApiPerson = "person" in m && m.person ? m.person : (m as ApiPerson);
  const rosterMember = "jersey_number" in m ? m : null;

  // Roles may arrive as a single string, an array under `role`, or a separate
  // `roles` array depending on the endpoint — consider them all.
  const rawRoles: unknown[] = [];
  if (rosterMember?.role !== undefined) rawRoles.push(rosterMember.role);
  if (Array.isArray(rosterMember?.roles)) rawRoles.push(...rosterMember.roles);

  // TopScore spells roles with spaces ("assistant coach"), so normalize and
  // rank them instead of comparing raw strings.
  const resolvedRole = resolveTeamRole(rawRoles);
  if (!resolvedRole && rawRoles.length > 0 && __DEV__) {
    console.warn(`Unknown team roles received from API: ${rawRoles.join(", ")}. Defaulting to "player".`);
  }
  const role: TeamMember["role"] = resolvedRole ?? "player";
  const personId = rosterMember?.person_id ?? person.person_id ?? person.id;
  if (personId == null) {
    if (__DEV__) console.warn("mapRosterMember: Missing person_id", { rosterMemberId: rosterMember?.id ?? null });
    return {
      id: String(rosterMember?.id ?? "unknown"),
      personId: "unknown",
      firstName: formatPlayerName(person.first_name ?? "Unknown"),
      lastName: formatPlayerName(person.last_name ?? "Member"),
      jerseyNumber: rosterMember?.jersey_number,
      position: rosterMember?.position,
      role: "player",
      avatarUrl: person.avatar_url ?? person.profile_picture ?? pickImageUrl(person.images),
      email: person.email,
      phone: person.phone,
      status: rosterMember?.status,
      joinedAt: rosterMember?.joined_at,
      gender: person.gender,
    };
  }
  return {
    id: String(rosterMember?.id ?? personId),
    personId: String(personId),
    firstName: formatPlayerName(person.first_name?.trim() ?? ""),
    lastName: formatPlayerName(person.last_name?.trim() ?? ""),
    jerseyNumber: rosterMember?.jersey_number,
    position: rosterMember?.position,
    role,
    avatarUrl: person.avatar_url ?? person.profile_picture ?? pickImageUrl(person.images),
    email: person.email,
    phone: person.phone,
    status: rosterMember?.status,
    joinedAt: rosterMember?.joined_at,
    gender: person.gender,
  };
}

export function mapRoster(roster: ApiTeam["roster"]): TeamMember[] {
  if (!roster) return [];
  return roster.map(mapRosterMember);
}

export function mapTeam(data: ApiTeam): Team {
  return {
    id: String(data.id),
    name: data.name,
    slug: data.slug,
    registrationStatus: data.status,
    eventId: data.event_id != null ? String(data.event_id) : undefined,
    division: data.division_name ?? data.division,
    sport: data.sport ?? "Ultimate Frisbee",
    season: data.season,
    logoUrl: data.logo_url ?? pickImageUrl(data.images),
    color: data.color,
    wins: data.record?.wins,
    losses: data.record?.losses,
    ties: data.record?.ties,
    roster: data.roster ? mapRoster(data.roster) : undefined,
    standingRoster: data.standing_roster ? mapRoster(data.standing_roster) : undefined,
    activeRoster: data.active_roster ? mapRoster(data.active_roster) : undefined,
    locations: data.locations
      ? (data.locations.map((loc) => mapLocation(loc)).filter((loc): loc is Location => loc !== undefined))
      : undefined,
    trueskillRating: data.trueskill_rating,
    rank: data.rank,
    captainId: data.captain_id != null ? String(data.captain_id) : undefined,
    isRegistered: data.is_registered,
    eventCount: data.event_count,
    myMembership: data.my_membership ? {
      role: resolveTeamRole(data.my_membership.role) ?? "player",
      joinedAt: data.my_membership.joined_at,
      status: data.my_membership.status,
    } : undefined,
  };
}

export function mapFamilyMember(data: ApiFamilyMember): FamilyMember {
  return {
    personId: String(data.person_id),
    name: data.name,
    email: data.email,
    role: data.role,
    isPrimary: data.is_primary,
  };
}

export function mapFamily(data: ApiFamily): Family {
  return {
    id: String(data.id),
    name: data.name,
    members: data.members?.map(mapFamilyMember) ?? [],
  };
}

export function mapMembership(data: ApiMembership): Membership {
  return {
    id: String(data.id),
    type: data.type,
    tier: data.tier,
    status: data.status as Membership["status"],
    startDate: data.start_date,
    endDate: data.end_date,
    organizationName: data.organization_name,
  };
}

export function mapAttendanceRecord(data: ApiAttendanceRecord): AttendanceRecord {
  return {
    personId: String(data.person_id),
    personName: data.person_name,
    status: data.status as AttendanceRecord["status"],
    respondedAt: data.responded_at,
    notes: data.notes,
  };
}

export function mapEventAttendance(data: ApiAttendance): EventAttendance {
  return {
    eventId: String(data.event_id),
    eventName: data.event_name,
    eventDate: data.event_date,
    teamId: String(data.team_id),
    records: data.records?.map(mapAttendanceRecord) ?? [],
    survey: data.survey ? {
      id: String(data.survey.id),
      name: data.survey.name,
      questions: data.survey.questions.map((q) => ({
        id: String(q.id),
        text: q.text,
        type: (["yes_no", "multiple_choice", "text"].includes(q.type) ? q.type : "text") as "yes_no" | "multiple_choice" | "text",
        options: q.options,
        pointValue: q.point_value ?? undefined,
        required: q.required,
      })),
      hoursAvailable: data.survey.hours_available,
      isDefault: data.survey.is_default,
    } : undefined,
  };
}

export function mapScheduleExport(data: ApiSchedule): ScheduleExport {
  return {
    teamId: String(data.team_id),
    icsUrl: data.ics_url ?? "",
    htmlUrl: data.html_url ?? "",
    googleCalendarUrl: data.google_calendar_url,
    outlookCalendarUrl: data.outlook_calendar_url,
  };
}

export function mapStandingEntry(data: ApiStandingEntry): TeamStanding {
  return {
    rank: data.rank,
    teamId: String(data.team_id),
    teamName: data.team_name,
    division: data.division,
    wins: data.wins,
    losses: data.losses,
    ties: data.ties,
    trueskillRating: data.trueskill_rating,
    gamesBehind: data.games_behind,
    pointDifferential: data.point_differential,
  };
}

export function mapStandings(data: ApiStandings): EventStandings {
  return {
    eventId: String(data.event_id),
    eventName: data.event_name,
    standings: data.standings?.map(mapStandingEntry) ?? [],
  };
}

export function mapPractice(data: ApiPractice): Practice {
  return {
    id: String(data.id),
    teamId: String(data.team_id),
    name: data.name,
    startDate: data.start_date,
    endDate: data.end_date,
    location: data.location ? mapLocation(data.location) : undefined,
    notes: data.notes,
    attendeeIds: data.attendee_ids?.map(String),
  };
}

export function mapWaiver(data: ApiWaiver): Waiver {
  return {
    id: String(data.id),
    name: data.name,
    description: data.description,
    eventId: data.event_id != null ? String(data.event_id) : undefined,
    productId: data.product_id != null ? String(data.product_id) : undefined,
    isSigned: data.is_signed,
    signedAt: data.signed_at,
    expiresAt: data.expires_at,
  };
}

export function mapPollOption(data: ApiPollOption): PollOption {
  return {
    id: String(data.id),
    text: data.text,
    votes: data.votes,
  };
}

export function mapPoll(data: ApiPoll): Poll {
  return {
    id: String(data.id),
    question: data.question,
    options: data.options?.map(mapPollOption) ?? [],
    expiresAt: data.expires_at,
    totalVotes: data.total_votes,
  };
}

export function mapNotification(data: ApiNotification): AppNotification {
  return {
    id: String(data.id),
    type: data.type,
    title: data.title,
    body: data.body,
    data: data.data,
    readAt: data.read_at,
    createdAt: data.created_at,
  };
}

export function mapBracketGame(data: ApiBracketGame): BracketGame {
  return {
    id: String(data.id),
    roundNumber: data.round_number,
    gameNumber: data.game_number,
    homeTeamId: data.home_team_id != null ? String(data.home_team_id) : undefined,
    homeTeamName: data.home_team_name,
    awayTeamId: data.away_team_id != null ? String(data.away_team_id) : undefined,
    awayTeamName: data.away_team_name,
    homeScore: data.home_score,
    awayScore: data.away_score,
    isComplete: data.is_complete,
    winnerId: data.winner_id != null ? String(data.winner_id) : undefined,
    bracketPosition: data.bracket_position,
  };
}

export function mapBracketRound(data: ApiBracketRound): BracketRound {
  return {
    number: data.number,
    name: data.name,
    games: data.games?.map(mapBracketGame) ?? [],
  };
}

export function mapBracket(data: ApiEventBracket): Bracket {
  const VALID_BRACKET_TYPES: BracketType[] = ["single_elimination", "double_elimination", "round_robin", "pool_play"];
  const type = VALID_BRACKET_TYPES.includes(data.type as BracketType)
    ? data.type as BracketType
    : "single_elimination";

  return {
    id: String(data.id),
    name: data.name,
    type,
    rounds: data.rounds?.map(mapBracketRound) ?? [],
  };
}

export function mapMailMessage(data: ApiMailMessage): MailMessage {
  return {
    id: String(data.id),
    subject: data.subject,
    body: data.body,
    sentAt: data.sent_at,
    recipientCount: data.recipient_count,
  };
}