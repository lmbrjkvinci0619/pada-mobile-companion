# TopScore API — live probe summary

Generated: 2026-12-09T20:22:05.407Z
Base URL: `https://pada.usetopscore.com`
Authenticated: no — public endpoints only

Documented endpoints: **140** (method + path pairs)

## Probe results

| # | Probe | Method + path | HTTP | API status | count |
|---|-------|---------------|------|-----------|-------|
| 1 | events (first page) | `GET /api/events?per_page=3` | 200 | 200 | 646 |
| 2 | events (first page, embedded Divisions) | `GET /api/events?per_page=3&fields%5B%5D=Divisions` | 200 | 200 | 646 |
| 3 | events (single by query param) | `GET /api/events?id=100000` | 200 | 200 | 1 |
| 4 | events (single by path — expected 404) | `GET /api/events/100000` | 404 | 404 | 0 |
| 5 | events (embedded Divisions) | `GET /api/events?id=100000&fields%5B%5D=Divisions` | 200 | 200 | 1 |
| 6 | events (singular Division — expected 403) | `GET /api/events?id=100000&fields%5B%5D=Division` | 403 | 403 | 0 |
| 7 | events (embedded Location) | `GET /api/events?id=100000&fields%5B%5D=Location` | 200 | 200 | 1 |
| 8 | event final standings | `GET /api/events/final_standings?event_id=100000` | 200 | 200 | 1 |
| 9 | divisions | `GET /api/divisions?event_id=100000` | 200 | 200 | 1 |
| 10 | teams for event | `GET /api/teams?event_id=100000` | 200 | 200 | 16 |
| 11 | teams without params (expected 400) | `GET /api/teams` | 400 | 400 | 0 |
| 12 | team show | `GET /api/teams/show?id=100012` | 200 | 200 | 1 |
| 13 | games for event | `GET /api/games?event_id=100000` | 200 | 200 | 94 |
| 14 | game show | `GET /api/games/show?id=100039` | 200 | 200 | 1 |
| 15 | games filter variables | `GET /api/games/filter_variables?event_id=100000` | 200 | 200 | 1 |
| 16 | game appearances | `GET /api/game_appearances?game_id=100039` | 200 | 200 | 0 |
| 17 | persons (team + event — roster) | `GET /api/persons?team_id=100012&event_id=100000&per_page=3` | 200 | 200 | 1 |
| 18 | persons (team + event, role=captain) | `GET /api/persons?team_id=100012&event_id=100000&role=captain&per_page=3` | 200 | 200 | 1 |
| 19 | persons (team + event, role=player) | `GET /api/persons?team_id=100012&event_id=100000&role=player&per_page=3` | 200 | 200 | 0 |
| 20 | persons (event only — rows filtered) | `GET /api/persons?event_id=100000&per_page=3` | 200 | 200 | 231 |
| 21 | team show (embedded Roster — expected 403) | `GET /api/teams/show?id=100012&fields%5B%5D=Roster` | 403 | 403 | 0 |
| 22 | current user (/api/persons/me) | `GET /api/persons/me` | 403 | 403 | 0 |
| 23 | auth test (/api/me) | `GET /api/me` | 200 | 200 | 1 |
| 24 | fields for event | `GET /api/fields?event_id=100000` | 200 | 200 | 2 |
| 25 | subfields | `GET /api/subfields?field_id=1` | 400 | 400 | 0 |
| 26 | tags | `GET /api/tags` | 200 | 200 | 12782 |
| 27 | schedule (expected 404) | `GET /api/schedule?event_id=100000` | 404 | 404 | 0 |
| 28 | person by path (expected 404) | `GET /api/persons/1` | 404 | 404 | 0 |
| 29 | team by path (expected 404) | `GET /api/teams/1` | 404 | 404 | 0 |
| 30 | registrations | `GET /api/registrations?event_id=100000&per_page=3` | 403 | 403 | 0 |
| 31 | memberships | `GET /api/memberships` | 400 | 400 | 0 |
| 32 | event series show | `GET /api/event_series/show` | 404 | 404 | 0 |
| 33 | surveys | `GET /api/surveys` | 401 | 401 | 0 |
| 34 | session days | `GET /api/session_days` | 400 | 400 | 0 |
| 35 | subscriptions | `GET /api/subscriptions` | 401 | 401 | 0 |

Status histogram: 200×20, 404×5, 403×4, 400×4, 401×2

## Errors observed

- `/api/events/100000` → 404: API endpoint not found.
- `/api/events?id=100000&fields%5B%5D=Division` → 403: Division may not be requested.
- `/api/teams` → 400: Must provide at least one of: id, event_id, person_id, slug
- `/api/teams/show?id=100012&fields%5B%5D=Roster` → 403: Roster may not be requested.
- `/api/persons/me` → 403: You are not a person.
- `/api/subfields?field_id=1` → 400: Please check this input. (field: field_id)
- `/api/schedule?event_id=100000` → 404: API endpoint not found.
- `/api/persons/1` → 404: API endpoint not found.
- `/api/teams/1` → 404: API endpoint not found.
- `/api/registrations?event_id=100000&per_page=3` → 403: Coordinators and admins only.
- `/api/memberships` → 400: Requires at least one of: person_id, organization_id
- `/api/event_series/show` → 404: Event series not found.
- `/api/surveys` → 401: Authentication required.
- `/api/session_days` → 400: One of the following params required: id, session_interval_id
- `/api/subscriptions` → 401: Authentication required.

## Observed response fields

Aggregated from every successful probe (nested keys are flattened, values omitted).

| Probe | Fields |
|-------|--------|
| events (first page) | `20`, `200`, `280`, `370`, `40`, `action`, `allow_team_admin_edit_schedule`, `array<`, `contact_email`, `count`, `created_at`, `creator_id`, `default_registrant_roles`, `end`, `errors`, `id`, `images`, `is_feature_event`, `is_hidden`, `is_public`, `is_roster_email_enabled`, `is_spirit_standings_enabled`, `location_id`, `media_item_id`, `model`, `name`, `organization_id`, `pending_teams_view_mode`, `rank_algorithm`, `ranking_weight`, `reg_close`, `reg_close_session_interval_offset`, `reg_close_timestamp`, `reg_open`, `reg_open_session_interval_offset`, `reg_open_timestamp`, `reg_waitlist`, `reg_waitlist_teams`, `reg_waitlist_teams_timestamp`, `reg_waitlist_timestamp`, `result`, `roster_view_mode`, `sell_network_products`, `site_id`, `slug`, `sport_id`, `start`, `status`, `twitter_handle`, `type`, `updated_at`, `website_url`, `youtube_key` |
| events (first page, embedded Divisions) | `20`, `200`, `280`, `370`, `40`, `Divisions`, `action`, `age_cutoff`, `allow_team_admin_edit_schedule`, `array<`, `camp_min_days`, `contact_email`, `count`, `created_at`, `creator_id`, `default_registrant_roles`, `division_ids`, `end`, `errors`, `event_id`, `external_id`, `female_cap`, `full_name`, `gender`, `id`, `images`, `is_feature_event`, `is_hidden`, `is_public`, `is_roster_email_enabled`, `is_spirit_standings_enabled`, `location_id`, `male_cap`, `max_age`, `max_roster_size`, `media_item_id`, `min_age`, `min_roster_size`, `model`, `name`, `organization_id`, `pending_teams_view_mode`, `person_cap`, `rank_algorithm`, `ranking_weight`, `reg_close`, `reg_close_session_interval_offset`, `reg_close_timestamp`, `reg_open`, `reg_open_session_interval_offset`, `reg_open_timestamp`, `reg_waitlist`, `reg_waitlist_teams`, `reg_waitlist_teams_timestamp`, `reg_waitlist_timestamp`, `result`, `roster_view_mode`, `sell_network_products`, `site_id`, `slug`, `sport_id`, `start`, `status`, `team_cap`, `twitter_handle`, `type`, `updated_at`, `uses_teams`, `website_url`, `youtube_key` |
| events (single by query param) | `20`, `200`, `280`, `370`, `40`, `action`, `allow_team_admin_edit_schedule`, `array<`, `contact_email`, `count`, `created_at`, `creator_id`, `default_registrant_roles`, `end`, `errors`, `id`, `images`, `is_feature_event`, `is_hidden`, `is_public`, `is_roster_email_enabled`, `is_spirit_standings_enabled`, `location_id`, `media_item_id`, `model`, `name`, `organization_id`, `pending_teams_view_mode`, `rank_algorithm`, `ranking_weight`, `reg_close`, `reg_close_session_interval_offset`, `reg_close_timestamp`, `reg_open`, `reg_open_session_interval_offset`, `reg_open_timestamp`, `reg_waitlist`, `reg_waitlist_teams`, `reg_waitlist_teams_timestamp`, `reg_waitlist_timestamp`, `result`, `roster_view_mode`, `sell_network_products`, `site_id`, `slug`, `sport_id`, `start`, `status`, `twitter_handle`, `type`, `updated_at`, `website_url`, `youtube_key` |
| events (single by path — expected 404) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| events (embedded Divisions) | `20`, `200`, `280`, `370`, `40`, `Divisions`, `action`, `age_cutoff`, `allow_team_admin_edit_schedule`, `array<`, `camp_min_days`, `contact_email`, `count`, `created_at`, `creator_id`, `default_registrant_roles`, `division_ids`, `end`, `errors`, `event_id`, `external_id`, `female_cap`, `full_name`, `gender`, `id`, `images`, `is_feature_event`, `is_hidden`, `is_public`, `is_roster_email_enabled`, `is_spirit_standings_enabled`, `location_id`, `male_cap`, `max_age`, `max_roster_size`, `media_item_id`, `min_age`, `min_roster_size`, `model`, `name`, `organization_id`, `pending_teams_view_mode`, `person_cap`, `rank_algorithm`, `ranking_weight`, `reg_close`, `reg_close_session_interval_offset`, `reg_close_timestamp`, `reg_open`, `reg_open_session_interval_offset`, `reg_open_timestamp`, `reg_waitlist`, `reg_waitlist_teams`, `reg_waitlist_teams_timestamp`, `reg_waitlist_timestamp`, `result`, `roster_view_mode`, `sell_network_products`, `site_id`, `slug`, `sport_id`, `start`, `status`, `team_cap`, `twitter_handle`, `type`, `updated_at`, `uses_teams`, `website_url`, `youtube_key` |
| events (singular Division — expected 403) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| events (embedded Location) | `20`, `200`, `280`, `370`, `40`, `Location`, `action`, `address_1`, `address_2`, `allow_team_admin_edit_schedule`, `array<`, `contact_email`, `count`, `country`, `created_at`, `creator_id`, `default_registrant_roles`, `end`, `errors`, `formatted_address`, `id`, `images`, `is_feature_event`, `is_hidden`, `is_manual_entered`, `is_public`, `is_roster_email_enabled`, `is_spirit_standings_enabled`, `latitude`, `locality`, `location_id`, `longitude`, `media_item_id`, `model`, `name`, `organization_id`, `pending_teams_view_mode`, `postal_code`, `rank_algorithm`, `ranking_weight`, `reg_close`, `reg_close_session_interval_offset`, `reg_close_timestamp`, `reg_open`, `reg_open_session_interval_offset`, `reg_open_timestamp`, `reg_waitlist`, `reg_waitlist_teams`, `reg_waitlist_teams_timestamp`, `reg_waitlist_timestamp`, `region`, `result`, `roster_view_mode`, `sell_network_products`, `site_id`, `slug`, `sport_id`, `start`, `status`, `timezone`, `twitter_handle`, `type`, `updated_at`, `website_url`, `youtube_key` |
| event final standings | `100001`, `20`, `200`, `280`, `370`, `40`, `action`, `array<`, `attendance_window`, `color`, `contact_email`, `count`, `created_at`, `creator_id`, `date_breakup`, `date_founded`, `errors`, `facebook_url`, `games_pending`, `id`, `images`, `is_event_team`, `is_game_report`, `is_tie`, `location_id`, `media_item_id`, `model`, `name`, `organization_id`, `place`, `result`, `school_id`, `site_id`, `slug`, `sport_id`, `status`, `subtitle`, `teams`, `thumb_url`, `title`, `twitter_name`, `type`, `updated_at`, `view_mode`, `website`, `youtube_key` |
| divisions | `action`, `age_cutoff`, `array<`, `camp_min_days`, `count`, `created_at`, `errors`, `event_id`, `external_id`, `female_cap`, `full_name`, `gender`, `id`, `male_cap`, `max_age`, `max_roster_size`, `min_age`, `min_roster_size`, `model`, `name`, `person_cap`, `reg_close`, `reg_close_timestamp`, `reg_open`, `reg_open_timestamp`, `result`, `status`, `team_cap`, `updated_at`, `uses_teams` |
| teams for event | `20`, `200`, `280`, `370`, `40`, `action`, `array<`, `attendance_window`, `color`, `count`, `created_at`, `date_breakup`, `date_founded`, `division_name`, `errors`, `facebook_url`, `id`, `images`, `is_event_team`, `media_item_id`, `model`, `name`, `result`, `site_id`, `slug`, `sport_id`, `status`, `twitter_name`, `type`, `updated_at`, `view_mode`, `website`, `youtube_key` |
| teams without params (expected 400) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| team show | `20`, `200`, `280`, `370`, `40`, `action`, `array<`, `attendance_window`, `color`, `count`, `created_at`, `date_breakup`, `date_founded`, `errors`, `facebook_url`, `id`, `images`, `is_event_team`, `media_item_id`, `model`, `name`, `result`, `site_id`, `slug`, `sport_id`, `status`, `twitter_name`, `type`, `updated_at`, `view_mode`, `website`, `youtube_key` |
| games for event | `20`, `200`, `280`, `370`, `40`, `AwayTeam`, `HomeTeam`, `action`, `array<`, `attendance_window`, `away_game_report_score`, `away_score`, `away_team_description`, `away_team_id`, `away_team_proxy_id`, `carryover_source_game_id`, `color`, `contact_email`, `count`, `created_at`, `creator_id`, `date_breakup`, `date_founded`, `division_name`, `end_date`, `end_datetime_tz`, `end_time`, `errors`, `event_id`, `event_name`, `facebook_url`, `field_id`, `field_name`, `field_number`, `field_reservation_id`, `home_game_report_score`, `home_score`, `home_team_description`, `home_team_id`, `home_team_proxy_id`, `id`, `images`, `is_event_team`, `is_forfeit`, `is_locked`, `is_played`, `is_practice`, `location_id`, `losing_team_id`, `media_item_id`, `model`, `name`, `organization_id`, `reported_at`, `result`, `school_id`, `site_id`, `slug`, `sport_id`, `stage_format`, `stage_id`, `stage_name`, `start_date`, `start_datetime_tz`, `start_time`, `status`, `twitter_name`, `type`, `updated_at`, `view_mode`, `website`, `winning_team_id`, `youtube_key` |
| game show | `AwayTeam`, `HomeTeam`, `action`, `array<`, `away_game_report_score`, `away_score`, `away_team_description`, `away_team_id`, `away_team_proxy_id`, `carryover_source_game_id`, `count`, `created_at`, `division_name`, `end_date`, `end_datetime_tz`, `end_time`, `errors`, `event_id`, `event_name`, `field_id`, `field_name`, `field_number`, `field_reservation_id`, `home_game_report_score`, `home_score`, `home_team_description`, `home_team_id`, `home_team_proxy_id`, `id`, `is_forfeit`, `is_locked`, `is_played`, `is_practice`, `losing_team_id`, `model`, `name`, `reported_at`, `result`, `stage_format`, `stage_id`, `stage_name`, `start_date`, `start_datetime_tz`, `start_time`, `status`, `updated_at`, `winning_team_id` |
| games filter variables | `100000`, `100001`, `100003`, `100004`, `100006`, `100007`, `100008`, `100009`, `100010`, `100011`, `100012`, `100013`, `100014`, `100015`, `100016`, `100017`, `100018`, `100019`, `100020`, `100021`, `action`, `array<`, `count`, `errors`, `fieldReservations`, `fields`, `result`, `stages`, `status`, `teams` |
| game appearances | `action`, `count`, `errors`, `result`, `status` |
| persons (team + event — roster) | `action`, `count`, `errors`, `result`, `status` |
| persons (team + event, role=captain) | `action`, `count`, `errors`, `result`, `status` |
| persons (team + event, role=player) | `action`, `count`, `errors`, `result`, `status` |
| persons (event only — rows filtered) | `action`, `count`, `errors`, `result`, `status` |
| team show (embedded Roster — expected 403) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| current user (/api/persons/me) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| auth test (/api/me) | `action`, `api_csrf_valid`, `array<`, `count`, `errors`, `person_id`, `result`, `status` |
| fields for event | `action`, `array<`, `contact_phone_number`, `count`, `errors`, `id`, `location_id`, `media_item_id`, `model`, `name`, `organization_id`, `page_id`, `result`, `slug`, `status`, `surface`, `website_url` |
| subfields | `action`, `array<`, `count`, `data`, `errors`, `field`, `is_auth`, `message`, `result`, `status`, `value` |
| tags | `20`, `200`, `280`, `370`, `40`, `action`, `array<`, `count`, `errors`, `id`, `images`, `media_item_id`, `model`, `name`, `organization_id`, `result`, `status` |
| schedule (expected 404) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| person by path (expected 404) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| team by path (expected 404) | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| registrations | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| memberships | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| event series show | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| surveys | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| session days | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |
| subscriptions | `action`, `array<`, `code`, `count`, `errors`, `is_auth`, `message`, `result`, `status` |

## Notes

- Response shapes are recorded as types only; no field values are stored, so no personal data is written.
- Authenticated rows are required for `/api/persons/me`, `role`/`my_membership` fields, and roster payloads. Re-run with `TOPSCORE_ACCESS_TOKEN` set to capture them.