# TopScore roles and permissions

Verified against the live API on **2026-12-09** and re-verified **2026-12-11**
(unauthenticated re-probe; 140 documented endpoints, surface unchanged); see
[`docs/api/`](./api/) for the raw probe and [`docs/topscore_api.md`](./topscore_api.md)
for the endpoint reference.

## Short version

- TopScore returns a role **filter**, not a role **field**.
- `/api/persons/me` gives the current person, their teams, and two capability
  flags — `is_desktop_edit_enabled`, `is_mobile_edit_enabled`.
- Team membership roles are only readable through `/api/registrations`
  (coordinators/admins only). Regular users must read their team role from the
  backend `team_members` mirror (D1, served by the Cloudflare Worker).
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

## Team role groupings (TopScore's own definitions)

From the TopScore admin UI copy (`TopScore API User Information and
Role-Based Access Control.txt`, §"Role Descriptions"). These are product
concepts; the API exposes the same names only as filter values. Eight
participant roles:

| Group | Roles | Meaning |
|-------|-------|---------|
| Team Admin | Captain, Coach, Assistant Coach, Admin | May edit the team and the team's registrations |
| Playing | Player, Captain | Counted against roster limits |
| Coach | Coach, Assistant Coach | Labelled "coach" on the roster list; not counted against roster limits |
| No special permissions | Chaperone, Volunteer, Staff | No extra privileges on the website |

Captain appears in both the team-admin and playing groups — captains manage
the team and count toward the roster. The API filter vocabulary additionally
accepts `coordinator`, `spirit captain`, and `sub`, which are not among the
eight participant roles.

TopScore also expects roles to be checked on app load rather than cached
indefinitely ("roles can change quickly"). The app honors this by re-seeding
`team_members` / `app_roles` from the caller's own API return at every login
(`sync-my-roles`).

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

The TopScore admin UI defines these levels (detailed in `TopScore API User
Information and Role-Based Access Control.txt`, §"Permission Levels"). The API
does not expose their names, so they are informational only:

| Level | Can do |
|-------|--------|
| Account Holder | Email/password stored in the system; no special privileges (nearly everyone) |
| Editor | Everything an Account Holder can do, plus editing site content (blog posts, pages, images). Cannot edit event pages unless marked Coordinator of that event |
| Score Reporter | Can view and report game results as if they were an event coordinator |
| Coordinator | Manage and edit all aspects of the events they are specified as Coordinator of; manage media they uploaded. Cannot edit financial transactions or issue refunds |
| Lite Admin | Edit any content on pages, add/edit events, manage and view people, create mailing lists, nearly everything else on a site. Cannot edit financial transactions or issue refunds; barred from other sensitive financial actions |
| Admin | Everything Lite Admins can, plus issue refunds. Cannot update the financial settings of a site |
| Trusted Admin | Everything above, plus change/edit/view all financial transactions, issue refunds, and update the financial settings of a site |

Organization-level permissions (Admin/Trusted Admin) can be assigned across all
sites in an organization via Admin > Settings > Organization.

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

Because TopScore supplies no role and no `myMembership`, step 3 is fed by the
D1 `team_members` mirror (via the Worker):

- `fetchMyTeamRoles(userId)` (`services/api/teams.ts`) →
  `/{topscore_team_id: role}/` resolved server-side by `me-bootstrap` /
  `user-capabilities` from `team_members` joined to `teams.topscore_id`.
- `withTeamRole(team, role)` / `withTeamRoles(teams, roles)` (`lib/roles.ts`)
  merge those roles into team objects. A role from TopScore always wins.
- `useMyTeamRoles(userId)` / `useMyTeamRole(teamId)` (`hooks/api/useTeamsApi.ts`)
  cache the lookup with React Query.

Server-side truth (`workers/src/routes/announcements.ts`, `create-announcement`
route):

- Re-reads the person from `/api/persons/me`.
- Org-admin / coordinator authority comes from the Worker-only `app_roles`
  table (D1). Team authority comes from the D1 `team_members` mirror.
  TopScore carries neither, so nothing is inferred from the bearer token.
- Writes the announcement only after that check; the client gate is UX, not
  security.

The same rule applies to `manage-announcement` in the same Worker route file: org admins
may manage everything, the author may manage their own post, coordinators may
manage anything except a `pada_org` post, and a team admin may manage posts
whose target is their team.

## How PadaHub decides who can report scores

`canUserReportTeamScores(team, user)` (`services/api/dashboard.ts`) allows:

1. `isScoreReporter`, `isCoordinator`, or `isTrustedAdmin` on the user, or
2. a team role of `captain` from `team.myMembership`.

Because TopScore never supplies `myMembership`, both screens that use it merge
the mirrored role first:

- `app/events/[id].tsx` (report-score button)
- `app/events/[id]/report-score.tsx` (`isAuthorized` guard)

```ts
const myTeamRole = useMyTeamRole(eventTeamId);
const authorizedTeam = team ? withTeamRole(team, myTeamRole) : team;
const canReport = canUserReportTeamScores(authorizedTeam, user);
```

TopScore still validates the POST when the score is submitted.

## Team-role mirror (D1)

`workers/migrations/0001_init.sql` (legacy rollback schema: `supabase/schema.sql`):

```sql
CREATE TABLE team_members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  topscore_person_id TEXT NOT NULL,
  role TEXT DEFAULT 'member',
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (team_id, topscore_person_id)
);
```

- `team_members.team_id` is the internal `teams.id`; the TopScore id lives in
  `teams.topscore_id`. Always join before comparing.
- `role` is free text; normalize with `normalizeTeamRole` before comparing.
- The default `'member'` is not a TopScore role and is ignored by role checks.
- D1 is reachable only through the Worker; no direct client access. Writes
  happen through the Worker routes `sync-my-roles` and `sync-team-members`.
- Each login self-seeds the caller's own rows via the `sync-my-roles` route, so
  a user's own team roles are available without staff action.
  `sync-team-members` remains for whole-org refreshes by staff and prunes stale
  members of synced teams only after a successful registrations lookup.

## Staff role allowlist

TopScore exposes no org-admin or coordinator name, so both live in the
Worker-only `app_roles` table (D1). Every row carries a `source` column:

- `source = 'manual'` (default) — written by an operator (`wrangler d1 execute`).
  The self-seeder never modifies manual rows, in either direction.
- `source = 'api-seed'` — written by the `sync-my-roles` Worker route from the
  caller's own API return at login; refreshed (and revoked) on every login.

```sql
CREATE TABLE app_roles (
  topscore_person_id TEXT PRIMARY KEY,
  is_org_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_org_admin IN (0, 1)),
  is_coordinator INTEGER NOT NULL DEFAULT 0 CHECK (is_coordinator IN (0, 1)),
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
```

### How `sync-my-roles` derives roles (verified live 2026-12-10)

- `GET /api/teams?person_id=<me>&registration_role=<role>` filters teams by the
  caller's registration role for that team. The role is **not** a returned
  field — you must probe per role with the TopScore role vocabulary
  (`assistant coach` with a space). Verified against a live account: the filter
  is enforced server-side (0 vs 23 rows for non-match vs match).
- `/api/registrations` returns `403 Coordinators and admins only.` for regular
  users (verified); a coordinator/admin token is expected to get 200. The
  route uses one probe read as a weak oracle that can only *grant*
  coordinator, never revoke it.
- `/api/persons/me` returns no role or permission fields at all;
  `is_desktop_edit_enabled` only means "may edit site content" and is ignored.

Mapping:

| Probe finds | Effect (on `api-seed` rows only) |
|---|---|
| `registration_role=coordinator` | `is_coordinator = true` |
| `registration_role=admin` | `is_org_admin = true` **and** `is_coordinator = true`; also stored as a team role |
| `registration_role=captain` / `coach` / `assistant coach` | rows in `team_members` for the caller (normalized `assistant_coach` etc.) |

A person may hold several roles at once (e.g. coordinator for an event and
captain of a team); each probe is independent, so all of them are picked up.
Team-role rows the caller no longer holds are deleted, but only when every
probe succeeded; on any probe failure nothing destructive runs. `teams` rows
are also upserted from the caller's `/api/teams` response.

- `user-capabilities` returns `is_org_admin`, `is_coordinator`, the site edit
  capability, and (on request) the caller's mirrored team roles.
- `sync-team-members` remains for whole-org refreshes from
  `/api/registrations` (staff token required); regular users no longer depend
  on it — their own rows self-seed at login.

## Verifying against a real user

The probe script accepts a user token:

```bash
TOPSCORE_ACCESS_TOKEN=<user access token> node scripts/probe-api.js
```

Then check `docs/api/response.shapes.json` for the `current user
(/api/persons/me)` entry. To mint a token from a local machine, either log in
through the app or call the Worker `/v1/topscore-token` route (`apikey` header
from `API_KEYS`) with `{"grant_type":"password","username":…,"password":…}`.

A client-credentials token identifies the owner of the OAuth key, not the
logged-in user, so do not use it to infer end-user roles.

## Known gaps

- `Team.myMembership` is never populated by TopScore. Any new screen that reads
  it must merge the mirrored role with `withTeamRole` / `useMyTeamRole`.
- There is no TopScore endpoint that lists a user's team roles for a regular
  user, so `team_members` has to be kept in sync by the sync jobs/Worker
  routes. A user with no mirror row gets no team-level permission.
- Dashboard team cards still render without a role unless the caller applies
  the same merge.
- Announcement reads are audience-scoped server-side: D1 is reachable only
  through the Worker, so the app reads through `list-announcements` (and
  `get`), which resolves the caller's audience keys (teams, divisions, events,
  `pada-global`) and queries D1 directly. Clients poll the content-free
  `announcement_signals` table via `announcement-signals`; rows are filtered
  to the caller's author/audience snapshot and clients refetch after a signal.

## Verification of the "TopScore API User Information and Role-Based Access Control" brief

The repo-root file `TopScore API User Information and Role-Based Access
Control.txt` mixes accurate TopScore product copy with speculative, invented
API behaviour. Status as of 2026-12-11:

**Accurate — folded into this document:**

- The eight participant roles and their groupings (team admin / playing /
  coach / no special permissions), see
  [Team role groupings](#team-role-groupings-topscores-own-definitions).
- The seven site permission levels, see
  [Site permission levels](#site-permission-levels-topscore-ui-concepts).
- "Roles can change quickly — check on app load." Implemented via login-time
  self-seeding in `sync-my-roles`.

**Inaccurate for this API — do not implement as written:**

| Claim in the brief | Reality (verified) |
|---|---|
| `/api/persons/me` returns `role`, `roles`, `permissions`, `organization_id`, `status`, `created_at`, `last_login` | Returns a person object (23 fields) + embedded `teams`; **no role/permission fields at all**. Only capability signals: `is_desktop_edit_enabled`, `is_mobile_edit_enabled` |
| `GET /api/teams?fields=my_membership` returns each caller's membership role | No such embed exists. `fields[]=Roster` → `403 Roster may not be requested.`; teams carry no `my_membership` and no `captain_id` |
| Role hierarchy `player / coach / captain / team_admin / league_admin / site_admin` | No `team_admin`, `league_admin`, or `site_admin` anywhere in the API. The filter vocabulary is `admin | assistant coach | captain | chaperone | coach | coordinator | player | spirit captain | staff | sub | volunteer` |
| `/api/registrations` exposes `league` / `team` objects with a `role` | Yes, but the whole endpoint is `403 Coordinators and admins only.` for regular users; there is no league-level role field |
| RLS policies on `announcements` using `auth.jwt()->>'person_id'` and a `user_league_roles` table | Not how PadaHub implements it. Announcement reads go through `list-announcements` + `announcement-signals` in the Cloudflare Worker; writes are authorized in `create-announcement` / `manage-announcement` against `app_roles` / `team_members` in D1. No `user_league_roles` table exists |
| Permission strings like `registrations.view`, `chat.send`, `scores.report` | No such permission strings exist in the API |
| `/api/help?model=person` documents the person model | `?model=` is ignored; it returns the full 140-endpoint list (re-verified 2026-12-11) |
| Suggested role-detection flow (`/api/persons/me` → `/api/registrations` → `/api/teams`) | Cannot work for regular users as written: registrations are coordinator-only and teams carry no membership role. The implemented flow probes `/api/teams?registration_role=…` at login instead (`sync-my-roles`) |

**Product questions from the brief** (not API facts, not yet implemented):
live scoring should surface the score-reporting option only once a game is
scheduled to start; only captains may change a team's score; scoring stays
open for a while after the game ends. Treat these as feature requests, not
verified platform behaviour.

**`fields` parameter (accurate part of the brief):** embedding relations works
as described — `fields[]=Person&fields[Event]=Location`-style nesting is valid
TopScore syntax. In practice only a few embeds are accepted and they are
case-sensitive (`Divisions`, `Location` on `/api/events`; `Transaction` /
`Product` on registrations is unverified — coordinator-gated). See
[`docs/topscore_api.md`](./topscore_api.md) §7.
