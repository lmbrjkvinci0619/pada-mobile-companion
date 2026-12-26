// Audience resolution + RPC reads shared between `list-announcements` and
// `home-bootstrap`. Mirrors the audience logic that has always lived in the
// list-announcements function (kept unchanged for old clients).

import { tsFetch } from "./topscore.ts";

/* deno-lint-ignore no-explicit-any */
export type SupabaseLike = any;

export const DEFAULT_ANNOUNCEMENT_LIMIT = 50;
export const MAX_ANNOUNCEMENT_LIMIT = 100;

async function tsGet(path: string, token: string): Promise<any | null> {
  const res = await tsFetch(path, { token });
  return res.status === 200 ? res.body : null;
}

export function addDivisionKeys(keys: Set<string>, event: Record<string, unknown>): void {
  const embedded = event?.Divisions;
  const divisions = embedded ? (Array.isArray(embedded) ? embedded : [embedded]) : [];
  for (const division of divisions) {
    const name = (division as { name?: unknown })?.name;
    if (typeof name === "string" && name.length > 0) keys.add(name);
  }
  if (typeof event?.division_name === "string" && event.division_name.length > 0) {
    keys.add(event.division_name);
  }
  if (typeof event?.division === "string" && event.division.length > 0) {
    keys.add(event.division);
  }
}

export async function resolveAudienceKeys(
  supabase: SupabaseLike,
  personId: string,
  token: string,
): Promise<string[]> {
  const keys = new Set<string>(["pada-global"]);

  // Mirror memberships cover teams whose role rows exist in Supabase.
  const { data: memberships } = await supabase
    .from("team_members")
    .select("teams!inner(topscore_id, division)")
    .eq("topscore_person_id", personId);
  for (const row of memberships ?? []) {
    const related = (row as { teams?: unknown }).teams;
    const team = Array.isArray(related) ? related[0] : related;
    const topscoreId = (team as { topscore_id?: unknown } | null | undefined)?.topscore_id;
    const division = (team as { division?: unknown } | null | undefined)?.division;
    if (typeof topscoreId === "string" && topscoreId.length > 0) keys.add(topscoreId);
    if (typeof division === "string" && division.length > 0) keys.add(division);
  }

  // Live teams are the authoritative membership list and carry the current
  // division name (`division_name`), which the mirror may not have.
  const [teamsPayload, eventsPayload] = await Promise.all([
    tsGet(`/api/teams?person_id=${encodeURIComponent(personId)}&per_page=100`, token),
    tsGet(
      `/api/events?person_id=${encodeURIComponent(personId)}&start=all&per_page=100&fields%5B%5D=Divisions`,
      token,
    ),
  ]);

  const teams = Array.isArray(teamsPayload?.result) ? teamsPayload.result : [];
  for (const team of teams) {
    if (team?.id !== undefined && team?.id !== null) keys.add(String(team.id));
    if (typeof team?.division_name === "string" && team.division_name.length > 0) {
      keys.add(team.division_name);
    }
    if (typeof team?.division === "string" && team.division.length > 0) {
      keys.add(team.division);
    }
  }

  const events = Array.isArray(eventsPayload?.result) ? eventsPayload.result : [];
  for (const event of events) {
    if (event?.id !== undefined && event?.id !== null) keys.add(String(event.id));
    if (event && typeof event === "object") addDivisionKeys(keys, event);
  }

  return [...keys].filter((key) => typeof key === "string" && key.length > 0 && key.length <= 200).slice(0, 1500);
}

export interface AnnouncementListResult {
  rows: Array<Record<string, unknown>>;
  pagination: { total: number; limit: number; offset: number; hasMore: boolean; nextOffset: number };
}

export async function listAudienceAnnouncements(
  supabase: SupabaseLike,
  personId: string,
  token: string,
  options: { limit?: number; offset?: number; audienceKeys?: string[] } = {},
): Promise<AnnouncementListResult> {
  const requestedLimit = Number(options.limit ?? DEFAULT_ANNOUNCEMENT_LIMIT);
  const limit = Math.min(
    Math.max(Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : DEFAULT_ANNOUNCEMENT_LIMIT, 1),
    MAX_ANNOUNCEMENT_LIMIT,
  );
  const requestedOffset = Number(options.offset ?? 0);
  const offset = Math.max(Number.isFinite(requestedOffset) ? Math.floor(requestedOffset) : 0, 0);
  const audienceKeys = options.audienceKeys ?? (await resolveAudienceKeys(supabase, personId, token));

  const { data, error } = await supabase.rpc("list_announcements_for_audience", {
    audience_keys: audienceKeys,
    person_id: personId,
    page_offset: offset,
    page_limit: limit,
  });
  if (error) throw new Error(`list_announcements_for_audience failed: ${error.message}`);

  const rows = Array.isArray(data) ? data : [];
  const total = rows.length > 0 ? Number(rows[0].total_count ?? rows.length) : 0;
  const dataRows = rows.map((row: Record<string, unknown>) => {
    const { total_count: _totalCount, ...announcement } = row;
    return announcement;
  });

  return {
    rows: dataRows,
    pagination: {
      total,
      limit,
      offset,
      hasMore: offset + dataRows.length < total,
      nextOffset: offset + dataRows.length,
    },
  };
}

export async function getAudienceAnnouncement(
  supabase: SupabaseLike,
  personId: string,
  token: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const audienceKeys = await resolveAudienceKeys(supabase, personId, token);
  const { data, error } = await supabase.rpc("get_announcement_for_audience", {
    announcement_id: id,
    audience_keys: audienceKeys,
    person_id: personId,
  });
  if (error) throw new Error(`get_announcement_for_audience failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  return (row as Record<string, unknown>) ?? null;
}
