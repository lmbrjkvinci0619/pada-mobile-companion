# TopScore roles and permissions

Verified against the live API on **2026-12-09**; see
[`docs/api/`](./api/) for the raw probe and [`docs/topscore_api.md`](./topscore_api.md)
for the endpoint reference.

## Short version

- TopScore returns a role **filter**, not a role **field**.
- `/api/persons/me` gives the current person, their teams, and two capability
  flags — `is_desktop_edit_enabled`, `is_mobile_edit_enabled`.
- Team membership roles are only readable through `/api/registrations`
  (coordinators/admins only). Regular users must read their team role from the
  Supabase `team_members` mirror.
- Roles are spelled with spaces (`"assistant coach"`, `"spirit captain"`).
  Normalize before comparing.

## Role vocabulary

From `GET /api/help?endpoint=/api/persons` (the `role` filter):

```
admin | assistant coach | captain | chaperone | coach | coordinator |
player | spirit captain | staff | sub | volunteer
```

The same list is used by:

- `GET /api/registrations` → `role`
- `GET /api/teams` → `registration_role`

App representation (`lib/roles.ts`, `types/index.ts`):

| TopScore | App |
|----------|-----|
| `assistant coach` | `assistant_coach` |
| `spirit captain` | `spirit_captain` |
| `admin` | `admin` |
| `sub` | `sub` |
| others | unchanged |

`normalizeTeamRole` also accepts legacy aliases: `team_admin` → `admin`,
`team_captain` → `captain`, `asst_coach` → `assistant_coach`,
`substitute` → `sub`.

Role groups (`lib/roles.ts`):

| Group | Roles | Used for |
|-------|-------|----------|
| `TEAM_ADMIN_ROLES` | captain, coach, assistant_coach, admin | editing a team, posting team announcements |
| `PLAYING_ROLES` | player, captain | roster limits |
| `COACH_ROLES` | coach, assistant_coach | coach labels |

`TEAM_ROLE_PRIORITY` ranks roles so a member with several roles resolves to the
highest-authority one.

## What the API actually returns

| Endpoint | Role? | Notes |
|----------|-------|-------|
| `GET /api/me` | no | `person_id` + `api_csrf_valid` only |
| `GET /api/persons/me` | no | full person object + embedded `teams`; no role, no permissions |
| `GET /api/persons?team_id&event_id` | no | person objects, not registrations: no role, no jersey |
| `GET /api/persons?role=…` | filter | e.g. `count: 16` captains in an event; rows are hidden anonymously |
| `GET /api/teams`, `/api/teams/show` | no | no `my_membership`, no `captain_id` |
| `GET /api/registrations` | **yes** | `role`/`roles`, but `403 Coordinators and admins only.` |
| `GET /api/memberships` | n/a | `403` for non-admins |

Site capability signals on the person object:

| Field | Meaning in this app |
|-------|---------------------|
| `is_desktop_edit_enabled` | site editing capability → `User.isSiteEditor` and (currently) `isCoordinator` |
| `is_mobile_edit_enabled` | mobile editing capability → same |

`mapPerson` (`lib/mappers/topscore.ts`) also reads `site_permission`,
`site_permissions`, `org_permissions`, and `is_admin`. **Those keys have never
been observed in a live payload**; they are tolerated for forward compatibility
but must not be relied on.

## Site permission levels (TopScore UI concepts)

The TopScore admin UI defines these levels. The API does not expose their
names, so they are informational only:

| Level | Can do |
|-------|--------|
| Account Holder | billing and account ownership |
| Editor | edit site content (maps to the edit flags) |
| Score Reporter | report scores |
| Coordinator | run leagues/events, read registrations |
| Lite Admin | limited admin |
| Admin | full site admin |
| Trusted Admin | full admin including financials |

## How PadaHub decides who can post an announcement

Client-side gate (`lib/permissions.ts`):

1. `isOrgAdmin(user)` — `isAdmin`, `isTrustedAdmin`, `isLiteAdmin`, or role
   `site_admin` / `admin`.
2. `canManageLeagueOrEvent(user)` — the above, or `isCoordinator` /
   `league_admin` / `coordinator`.
3. `getManagedTeamIds(teams, userId)` — a team is managed when
   `team.myMembership.role` is a team-admin role, or `team.captainId === userId`.
4. `canCreateAnnouncement(user, teams)` — any of the above, or the person's own
   role normalizing to a team-admin role.

Because TopScore supplies no role and no `myMembership`, step 3 is fed by
Supabase:

- `fetchMyTeamRoles(userId)` → `/{topscore_team_id: role}/` from
  `team_members` joined to `teams.topscore_id`.
- `withTeamRoles(teams, roles)` merges those roles into team objects.
- `useMyTeamRoles(userId)` caches the lookup with React Query.

Server-side truth (`supabase/functions/create-announcement`):

- Re-reads the person from `/api/persons/me`.
- Accepts org admins, coordinators, Supabase `team_members` admins, and
  TopScore team membership where available.
- Writes the announcement only after that check; the client gate is UX, not
  security.

## Supabase role mirror

`supabase/schema.sql`:

```sql
CREATE TABLE team_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID REFERENCES teams(id) ON DELETE CASCADE,
  topscore_person_id TEXT NOT NULL,
  role TEXT DEFAULT 'member',
  joined_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (team_id, topscore_person_id)
);
```

- `team_members.team_id` is the internal UUID; the TopScore id lives in
  `teams.topscore_id`. Always join before comparing.
- `role` is free text; normalize with `normalizeTeamRole` before comparing.
- The default `'member'` is not a TopScore role and is ignored by role checks.
- The table is publicly readable (RLS), writes happen through edge functions.

## Verifying against a real user

The probe script accepts a user token:

```bash
TOPSCORE_ACCESS_TOKEN=<user access token> node scripts/probe-api.js
```

Then check `docs/api/response.shapes.json` for the `current user
(/api/persons/me)` entry. To mint a token from a local machine, either log in
through the app or call the `topscore-token` function with
`{"grant_type":"password","username":…,"password":…}`.

A client-credentials token identifies the owner of the OAuth key, not the
logged-in user, so do not use it to infer end-user roles.

## Known gaps

- `Team.myMembership` is never populated by TopScore. Anything that reads it
  (dashboard team cards, score reporting authorization) needs the same
  `withTeamRoles` treatment used by announcements.
- `canUserReportTeamScores` therefore only works for org-level roles today.
- There is no API endpoint that lists a user's team roles for a regular user.
