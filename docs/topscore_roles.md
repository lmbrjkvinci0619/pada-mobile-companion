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
| `is_desktop_edit_enabled` | site editing capability → `User.isSiteEditor` only |
| `is_mobile_edit_enabled` | mobile editing capability → same |

Editing site content is **not** league authority. `mapPerson` no longer turns
the edit flags into `isCoordinator`; coordinator and org-admin status come from
the `app_roles` table through the `user-capabilities` edge function.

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

- `fetchMyTeamRoles(userId)` (`services/api/teams.ts`) →
  `/{topscore_team_id: role}/` from `team_members` joined to `teams.topscore_id`.
- `withTeamRole(team, role)` / `withTeamRoles(teams, roles)` (`lib/roles.ts`)
  merge those roles into team objects. A role from TopScore always wins.
- `useMyTeamRoles(userId)` / `useMyTeamRole(teamId)` (`hooks/api/useTeamsApi.ts`)
  cache the lookup with React Query.

Server-side truth (`supabase/functions/create-announcement`):

- Re-reads the person from `/api/persons/me`.
- Org-admin / coordinator authority comes from the service-role-only
  `app_roles` table. Team authority comes from the `team_members` mirror.
  TopScore carries neither, so nothing is inferred from the bearer token.
- Writes the announcement only after that check; the client gate is UX, not
  security.

The same rule applies to `supabase/functions/manage-announcement`: org admins
may manage everything, the author may manage their own post, coordinators may
manage anything except a `pada_org` post, and a team admin may manage posts
whose target is their team.

## How PadaHub decides who can report scores

`canUserReportTeamScores(team, user)` (`services/api/dashboard.ts`) allows:

1. `isScoreReporter`, `isCoordinator`, or `isTrustedAdmin` on the user, or
2. a team role of `captain` from `team.myMembership`.

Because TopScore never supplies `myMembership`, both screens that use it merge
the Supabase role first:

- `app/events/[id].tsx` (report-score button)
- `app/events/[id]/report-score.tsx` (`isAuthorized` guard)

```ts
const myTeamRole = useMyTeamRole(eventTeamId);
const authorizedTeam = team ? withTeamRole(team, myTeamRole) : team;
const canReport = canUserReportTeamScores(authorizedTeam, user);
```

TopScore still validates the POST when the score is submitted.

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

## Staff role allowlist

TopScore exposes no org-admin or coordinator name, so both are stored
explicitly:

```sql
CREATE TABLE app_roles (
  topscore_person_id TEXT PRIMARY KEY,
  is_org_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_coordinator BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
```

- Service-role only: no anon/authenticated policies. An operator seeds it (SQL
  editor or a trusted job); clients only read it through edge functions.
- `user-capabilities` returns `is_org_admin`, `is_coordinator`, the site edit
  capability, and (on request) the caller's mirrored team roles.
- `sync-team-members` refreshes `teams` / `team_members` from
  `/api/registrations`. Only a coordinator/admin token can read registrations,
  so a captain's own role is only available once a staff member has seeded the
  mirror.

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

- `Team.myMembership` is never populated by TopScore. Any new screen that reads
  it must merge the Supabase role with `withTeamRole` / `useMyTeamRole`.
- There is no TopScore endpoint that lists a user's team roles for a regular
  user, so `team_members` has to be kept in sync by the sync jobs/edge
  functions. A user with no mirror row gets no team-level permission.
- Dashboard team cards still render without a role unless the caller applies
  the same merge.
- Announcement reads are audience-scoped server-side: the `announcements` table
  has no anon SELECT policy, so the app reads through `list-announcements`,
  which resolves the caller's audience keys (teams, divisions, events,
  `pada-global`) and reads via the service-role-only SQL functions
  `list_announcements_for_audience` / `get_announcement_for_audience`.
  Realtime broadcasts a content-free `announcement_signals` row; clients
  refetch after a signal.
