// Compact server-side port of the client's TopScore mappers (`lib/mappers/topscore.ts`)
// used by `home-bootstrap` so its response mirrors the client's `Event`,
// `Team`, and `Announcement` shapes and can seed existing React Query keys.
// Keep in sync with `lib/mappers/topscore.ts` when client shapes change.

import { decodeEntities } from "./padaExtract.ts";

/* deno-lint-ignore no-explicit-any */
type Json = any;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function pickImageUrl(images: unknown): string | undefined {
  if (!images || typeof images !== "object") return undefined;
  const map = images as Record<string, unknown>;
  for (const size of ["370", "280", "200", "40", "20"]) {
    if (typeof map[size] === "string" && map[size]) return map[size] as string;
  }
  const first = Object.values(map).find((v): v is string => typeof v === "string" && v.length > 0);
  return first;
}

function toLocalTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.includes(" ") ? value.replace(" ", "T") : value;
}

function toOptionalString(val: unknown): string | undefined {
  if (val === null || val === undefined || val === "") return undefined;
  return String(val);
}

function toFiniteNumber(val: unknown): number | undefined {
  if (val === null || val === undefined || val === "") return undefined;
  const num = typeof val === "number" ? val : Number(val);
  return Number.isFinite(num) ? num : undefined;
}

export function mapLocation(data: Json) {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  if (d.id === null || d.id === undefined) return undefined;
  const address = [d.address ?? d.address_1, d.address_2]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(", ");
  return {
    id: String(d.id),
    name: typeof d.name === "string" ? d.name : typeof d.formatted_address === "string" ? d.formatted_address : "",
    address: address || (typeof d.formatted_address === "string" ? d.formatted_address : ""),
    city: typeof d.city === "string" ? d.city : typeof d.locality === "string" ? d.locality : "",
    state: typeof d.state === "string" ? d.state : typeof d.region === "string" ? d.region : undefined,
    zip: toOptionalString(d.zip ?? d.postal_code),
    latitude: toFiniteNumber(d.latitude),
    longitude: toFiniteNumber(d.longitude),
    fieldCount: toFiniteNumber(d.field_count),
    notes: typeof d.notes === "string" ? d.notes : undefined,
    isIndoor: typeof d.is_indoor === "boolean" ? d.is_indoor : undefined,
  };
}

function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">"),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const VALID_EVENT_TYPES = new Set(["game", "practice", "tournament", "other"]);
const VALID_EVENT_STATUSES = new Set(["scheduled", "in_progress", "completed", "cancelled", "postponed"]);

function mapEventType(type: unknown): string {
  return typeof type === "string" && VALID_EVENT_TYPES.has(type) ? type : "other";
}

function mapEventStatus(status: unknown): string {
  if (typeof status !== "string" || !status) return "scheduled";
  if (VALID_EVENT_STATUSES.has(status)) return status;
  if (status === "active" || status === "happening" || status === "registering") return "scheduled";
  return "scheduled";
}

function mapDivisionNames(data: Record<string, unknown>): string[] {
  const embedded = data.Divisions;
  const divisions = embedded ? (Array.isArray(embedded) ? embedded : [embedded]) : [];
  const names = divisions
    .map((division) => record(division).name)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
  if (names.length > 0) return names;
  if (typeof data.division === "string" && data.division) return [data.division];
  if (typeof data.division_name === "string" && data.division_name) return [data.division_name];
  return [];
}

function mapTagNames(data: Record<string, unknown>): string[] {
  const embedded = data.Tags;
  const tags = embedded ? (Array.isArray(embedded) ? embedded : [embedded]) : [];
  return tags
    .map((tag) => (typeof record(tag).name === "string" ? (record(tag).name as string).trim().toLowerCase() : ""))
    .filter((name) => name.length > 0);
}

export function mapEvent(data: Json) {
  const raw = record(data);
  const title = typeof raw.name === "string" ? raw.name : typeof raw.title === "string" ? raw.title : undefined;
  const teamName = typeof raw.team_name === "string" ? raw.team_name : undefined;
  const opponentName = typeof raw.opponent_name === "string" ? raw.opponent_name : undefined;
  const fallbackTitle = teamName && opponentName
    ? `${teamName} vs ${opponentName}`
    : teamName ?? opponentName ?? "Untitled Event";
  const divisions = mapDivisionNames(raw);
  const scoreRaw = record(raw.score);
  const hasScore = raw.score && typeof raw.score === "object";
  const location = mapLocation(raw.location ?? raw.Location);
  const notes = typeof raw.notes === "string"
    ? raw.notes
    : typeof raw.description === "string"
      ? stripHtml(raw.description)
      : typeof raw.summary === "string"
        ? stripHtml(raw.summary)
        : undefined;

  return {
    id: String(raw.id),
    type: mapEventType(raw.type),
    rawType: typeof raw.type === "string" ? raw.type.trim() || undefined : undefined,
    status: mapEventStatus(raw.status),
    title: title ?? fallbackTitle,
    startDate: toLocalTimestamp(raw.start_date ?? raw.start),
    endDate: toLocalTimestamp(raw.end_date ?? raw.end),
    slug: typeof raw.slug === "string" ? raw.slug : undefined,
    eventName: typeof raw.name === "string" ? raw.name : undefined,
    teamId: raw.team_id != null ? String(raw.team_id) : undefined,
    teamName,
    opponentId: raw.opponent_id != null ? String(raw.opponent_id) : undefined,
    opponentName,
    location,
    notes,
    attendance: toFiniteNumber(raw.attendance),
    score: hasScore
      ? {
        homeTeamName: typeof scoreRaw.home_team_name === "string" ? scoreRaw.home_team_name : "",
        awayTeamName: typeof scoreRaw.away_team_name === "string" ? scoreRaw.away_team_name : "",
        homeScore: toFiniteNumber(scoreRaw.home_score) ?? 0,
        awayScore: toFiniteNumber(scoreRaw.away_score) ?? 0,
        reportedAt: typeof scoreRaw.reported_at === "string" ? scoreRaw.reported_at : undefined,
        reportedBy: typeof scoreRaw.reported_by === "string" ? scoreRaw.reported_by : undefined,
        isOvertime: typeof scoreRaw.is_overtime === "boolean" ? scoreRaw.is_overtime : undefined,
        isFinal: typeof scoreRaw.is_final === "boolean" ? scoreRaw.is_final : undefined,
      }
      : undefined,
    isHome: typeof raw.is_home === "boolean" ? raw.is_home : undefined,
    bracketName: typeof raw.bracket_name === "string" ? raw.bracket_name : undefined,
    poolName: typeof raw.pool_name === "string" ? raw.pool_name : undefined,
    roundNumber: toFiniteNumber(raw.round_number),
    gameNumber: toFiniteNumber(raw.game_number),
    division: divisions[0],
    divisions,
    tags: mapTagNames(raw),
    registrationOpens: toLocalTimestamp(raw.reg_open),
    registrationCloses: toLocalTimestamp(raw.reg_close),
    imageUrl: pickImageUrl(raw.images),
  };
}

const GAME_STATUS_MAP: Record<string, string> = {
  teams_not_set: "scheduled",
  scheduled: "scheduled",
  in_progress: "in_progress",
  has_outcome: "completed",
};

function mapGameStatus(data: Record<string, unknown>): string {
  if (typeof data.status === "string" && GAME_STATUS_MAP[data.status]) return GAME_STATUS_MAP[data.status];
  if (data.is_played) return "completed";
  return "scheduled";
}

function mapGameLocation(data: Record<string, unknown>) {
  const explicit = mapLocation(data.location ?? data.Location);
  if (explicit) return explicit;
  if (typeof data.field_name === "string" || data.field_number != null) {
    return {
      id: data.field_id != null ? String(data.field_id) : "field",
      name: typeof data.field_name === "string" ? data.field_name : `Field ${String(data.field_number)}`,
      address: "",
      city: "",
    };
  }
  return undefined;
}

export function mapGame(data: Json) {
  const raw = record(data);
  const homeName = (typeof raw.home_team_description === "string" ? raw.home_team_description : undefined) ??
    (typeof raw.home_team_name === "string" ? raw.home_team_name : undefined);
  const awayName = (typeof raw.away_team_description === "string" ? raw.away_team_description : undefined) ??
    (typeof raw.away_team_name === "string" ? raw.away_team_name : undefined);
  const fallbackTitle = homeName && awayName
    ? `${homeName} vs ${awayName}`
    : homeName ?? awayName ?? "Untitled Game";
  const homeScore = toFiniteNumber(raw.home_score);
  const awayScore = toFiniteNumber(raw.away_score);
  const score = homeScore != null || awayScore != null
    ? {
      homeTeamName: homeName ?? "",
      awayTeamName: awayName ?? "",
      homeScore: homeScore ?? 0,
      awayScore: awayScore ?? 0,
      isOvertime: typeof raw.is_overtime === "boolean" ? raw.is_overtime : undefined,
      isFinal: typeof raw.is_final === "boolean" ? raw.is_final : undefined,
    }
    : undefined;
  const start = (typeof raw.start_datetime_tz === "string" ? raw.start_datetime_tz : undefined) ??
    (typeof raw.start_date === "string" && typeof raw.start_time === "string"
      ? `${raw.start_date} ${raw.start_time}`
      : typeof raw.start_date === "string"
        ? raw.start_date
        : undefined) ??
    (typeof raw.scheduled_date === "string" ? raw.scheduled_date : undefined);
  const location = mapGameLocation(raw);

  return {
    id: String(raw.id),
    type: "game",
    status: mapGameStatus(raw),
    title: fallbackTitle,
    startDate: toLocalTimestamp(start),
    endDate: toLocalTimestamp(raw.end_datetime_tz),
    eventName: typeof raw.event_name === "string" ? raw.event_name : undefined,
    eventId: raw.event_id != null ? String(raw.event_id) : undefined,
    fieldName: typeof raw.field_name === "string" ? raw.field_name : location?.name,
    teamId: raw.home_team_id != null ? String(raw.home_team_id) : undefined,
    teamName: homeName,
    opponentId: raw.away_team_id != null ? String(raw.away_team_id) : undefined,
    opponentName: awayName,
    location,
    notes: typeof raw.notes === "string" ? raw.notes : undefined,
    score,
    isHome: undefined,
    bracketName: typeof raw.bracket_name === "string" ? raw.bracket_name : undefined,
    poolName: typeof raw.pool_name === "string" ? raw.pool_name : undefined,
    roundNumber: toFiniteNumber(raw.round_number),
    gameNumber: toFiniteNumber(raw.game_number),
    division: typeof raw.division === "string" ? raw.division : undefined,
    homeTeamLogoUrl: pickImageUrl(record(raw.HomeTeam).images),
    awayTeamLogoUrl: pickImageUrl(record(raw.AwayTeam).images),
  };
}

export function mapTeam(data: Json) {
  const raw = record(data);
  const membership = raw.my_membership && typeof raw.my_membership === "object" ? record(raw.my_membership) : null;
  const rec = record(raw.record);
  return {
    id: String(raw.id),
    name: typeof raw.name === "string" ? raw.name : `Team ${String(raw.id)}`,
    slug: typeof raw.slug === "string" ? raw.slug : undefined,
    registrationStatus: typeof raw.status === "string" ? raw.status : undefined,
    eventId: raw.event_id != null ? String(raw.event_id) : undefined,
    division: (typeof raw.division_name === "string" ? raw.division_name : undefined) ??
      (typeof raw.division === "string" ? raw.division : undefined),
    sport: typeof raw.sport === "string" ? raw.sport : "Ultimate Frisbee",
    season: typeof raw.season === "string" ? raw.season : undefined,
    logoUrl: (typeof raw.logo_url === "string" ? raw.logo_url : undefined) ?? pickImageUrl(raw.images),
    color: typeof raw.color === "string" ? raw.color : undefined,
    wins: toFiniteNumber(rec.wins),
    losses: toFiniteNumber(rec.losses),
    ties: toFiniteNumber(rec.ties),
    trueskillRating: toFiniteNumber(raw.trueskill_rating),
    rank: toFiniteNumber(raw.rank),
    captainId: raw.captain_id != null ? String(raw.captain_id) : undefined,
    isRegistered: typeof raw.is_registered === "boolean" ? raw.is_registered : undefined,
    eventCount: toFiniteNumber(raw.event_count),
    myMembership: membership
      ? {
        role: typeof membership.role === "string" ? membership.role : "player",
        joinedAt: typeof membership.joined_at === "string" ? membership.joined_at : undefined,
        status: typeof membership.status === "string" ? membership.status : undefined,
      }
      : undefined,
  };
}

export function mapAnnouncementRow(row: Record<string, unknown>) {
  const plain = (value: unknown) =>
    decodeEntities(
      String(value ?? "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li)>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'"),
    ).trim();

  return {
    id: String(row.id ?? ""),
    authorId: String(row.author_id ?? ""),
    authorName: String(row.author_name ?? ""),
    authorRole: String(row.author_role ?? ""),
    announcementType: String(row.announcement_type ?? "league_longterm"),
    targetType: String(row.target_type ?? "global"),
    targetId: String(row.target_id ?? ""),
    title: plain(row.title),
    content: plain(row.content),
    isUrgent: row.is_urgent === true,
    isRead: false,
    createdAt: String(row.created_at ?? ""),
    expiresAt: row.expires_at == null ? undefined : String(row.expires_at),
  };
}
