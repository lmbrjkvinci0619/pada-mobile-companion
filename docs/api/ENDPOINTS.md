# TopScore API — endpoint map

Generated: 2026-12-09T20:22:05.411Z

Every endpoint in `GET /api/help` (140 method/path pairs).
“Anonymous” is the status of a bare `GET` with no token or parameters —
it is a permission signal, not proof the endpoint is unusable when a
token or the required parameters are supplied.

## GET (49)

| Endpoint | Parameters | Anonymous |
|----------|-----------|-----------|
| `/api/help` | endpoint, full | 200 |
| `/api/me` | — | 200 |
| `/api/auth_connect_session` | — | 404 (This route is only on the login site.) |
| `/api/events` | age, ancestor_page_id, all_tags, end, event_series_id, event_status, family_id, id, gender, order_by, organization_id, person_id, +24 | 200 |
| `/api/events/final_standings` | — | 404 (No event found) |
| `/api/event_series/show` | — | 404 (Event series not found.) |
| `/api/tags` | include_shared, name, organization_id, service_id, event_id, search, has_feature_event_product | 200 |
| `/api/tags/show` | include_shared, name, organization_id, service_id, event_id, search, has_feature_event_product | 404 (Tag not found.) |
| `/api/games` | id, site_id, network_id, event_id, stage_id, team_id, team, field_id, field, division_id, person_id, schedule_group_id, +28 | 200 |
| `/api/games/show` | id, site_id, network_id, event_id, stage_id, team_id, team, field_id, field, division_id, person_id, schedule_group_id, +28 | 404 (Game not found) |
| `/api/games/filter_variables` | — | 400 (Missing required field: event_id or team_slug) |
| `/api/game_appearances` | id, game_id, person_id, survey_answer_set_id, is_attending, page, per_page | 400 (One of the following params required: id, game_id) |
| `/api/surveys` | id, event_id, is_scorable, order, organization_id, product_id, reuse_answers, search, type | 401 (Authentication required.) |
| `/api/surveys/show` | id, event_id, is_scorable, order, organization_id, product_id, reuse_answers, search, type | 404 (Survey not found.) |
| `/api/transactions` | id, account_manager_id, coupon_code, event_id, event_type, from, has_coupon, initiating_organization_id, involving_person_id, is_active, is_on_public_site, is_past_event, +24 | 401 (Unauthorized) |
| `/api/transactions/summary` | — | 401 (Unauthorized) |
| `/api/transactions/show` | id, account_manager_id, coupon_code, event_id, event_type, from, has_coupon, initiating_organization_id, involving_person_id, is_active, is_on_public_site, is_past_event, +24 | 404 (Transaction not found.) |
| `/api/coupons` | ids, code, quantity, unit, gender, new_player, is_disabled, is_auto_apply, is_credit, organization_id, page, per_page | 401 (Unauthorized) |
| `/api/coupons/show` | ids, code, quantity, unit, gender, new_player, is_disabled, is_auto_apply, is_credit, organization_id, page, per_page | 404 (Coupon not found.) |
| `/api/products` | id, site_id, organization_id, event_id, accounting_code, allow_variations, category_ids, tier_ids, site_list_scope, is_active, is_shopable, is_registration_excluded, +14 | 200 |
| `/api/products/show` | id, site_id, organization_id, event_id, accounting_code, allow_variations, category_ids, tier_ids, site_list_scope, is_active, is_shopable, is_registration_excluded, +14 | 404 (Product not found.) |
| `/api/membership-tiers` | id, organization_id, name, is_network, is_active | 400 ("organization_id" required.) |
| `/api/registrations` | id, creator_id, division_id, event_id, event_through, event_series_id, event_status, events, from, gender, group_status, has_coupon_credit, +37 | 400 (Event id required.) |
| `/api/registrations/count` | — | 400 (Event id required.) |
| `/api/divisions` | id, event_id, event_name, organization_id, search, name, all_tags, end, event_status, age, gender, order_by, +18 | 400 (event_id required) |
| `/api/divisions/final_results` | — | 404 (No division found) |
| `/api/fields` | event_id, organization_id | 400 ("event_id" required.) |
| `/api/subfields` | id, field_id, label, organization_id, page, per_page | 400 ("field_id" required.) |
| `/api/field_atoms` | id, field_id, label, page, per_page | 400 ("field_id" required.) |
| `/api/teams` | id, name, division_id, event_id, person_id, school_id, active, registration_role, registration_status, slug | 400 (Must provide at least one of: id, event_id, person_id, slug) |
| `/api/teams/show` | id, name, division_id, event_id, person_id, school_id, active, registration_role, registration_status, slug | 400 (id required) |
| `/api/persons` | id, account_manager_id, current_events_only, division_id, email, event_id, event_roster_view_modes, family_id, first_name, gender, group_id, include_network, +41 | 401 (Authentication required.) |
| `/api/persons/me` | — | 403 (You are not a person.) |
| `/api/schools` | id, name, slug, has_teams, page, per_page | 200 |
| `/api/session_days` | id, session_interval_id, is_enabled, date, division_id, event_id, page, per_page | 400 (One of the following params required: id, session_interval_id) |
| `/api/session_intervals` | id, division_id, start_date, end_date, page, per_page | 400 (One of the following params required: id, division_id) |
| `/api/session_day_registrations` | id, session_day_id, registration_id, product_id, purchase_id, page, per_page | 400 ("id" required.) |
| `/api/event_product_attributes` | — | 400 (One of the following params required: id, product_id) |
| `/api/game-actions` | id, game_id, actor_id, target_id, team_id, quantity, action_type, event_id, division_id, stage_id, person_id | 400 (Requires at least one of: event_id, game_id, actor_id, target_id, team_id) |
| `/api/pricing_rules` | position, tier, is_available, days, cost, block_interval, start_time, end_time, start_date, end_date, product_id | 400 ("product_id" required.) |
| `/api/field_reservations` | id, start_time, end_time, start_date, end_date, status, subfield_id, purchase_id, event_id, division_id, stage_id, creator_id, +14 | 200 |
| `/api/field_timeslots` | event_id | 400 ("event_id" required.) |
| `/api/subscriptions` | id, person_id, owner_id, involving_person_id, subscription_plan_id, stripe_subscription_id, last_payment_date, next_payment_date, is_active, product_id, site_id, organization_id, +3 | 401 (Authentication required.) |
| `/api/site_event_waivers` | — | 400 (Unexpected extra form field named 'in_order'.) |
| `/api/site_event_surveys` | — | 400 (Unexpected extra form field named 'in_order'.) |
| `/api/baggage_groups` | owner_id, is_approved, event_id, division_id, person_id | 200 |
| `/api/schedule_templates` | id, organization_id | 400 (organization_id: Please provide this.) |
| `/api/export_templates` | id, organization_id, name | 400 (One of the following params required: organization_id, id) |
| `/api/memberships` | organization_id, product_id, person_id, involving_person_id, team_id, is_synced, status, include_network, is_active, min_cost, max_cost, name, +9 | 400 (Requires at least one of: person_id, organization_id) |

## POST (91)

| Endpoint | Parameters | Anonymous |
|----------|-----------|-----------|
| `/api/oauth/server` | — | — (not probed) |
| `/api/me` | — | — (not probed) |
| `/api/events/basic/new` | — | — (not probed) |
| `/api/events/basic/edit` | — | — (not probed) |
| `/api/events/basic/mode` | — | — (not probed) |
| `/api/events/basic/reservations` | — | — (not probed) |
| `/api/events/edit` | creator_id, end, event_status, id, is_public, is_hidden, name, location_id, organization_id, sport_id, site_id, start, +8 | — (not probed) |
| `/api/events/delete` | — | — (not probed) |
| `/api/events/edit-data-collection` | — | — (not probed) |
| `/api/events/basic/editPricePointsOrder` | — | — (not probed) |
| `/api/tags/edit` | id, include_shared, name, organization_id, media_item_id | — (not probed) |
| `/api/tags/new` | id, include_shared, name, organization_id, media_item_id | — (not probed) |
| `/api/tags/delete` | id, include_shared, name, organization_id, media_item_id | — (not probed) |
| `/api/taggings/edit` | id, is_tag_owner_approved, is_item_owner_approved | — (not probed) |
| `/api/taggings/delete` | id, is_tag_owner_approved, is_item_owner_approved | — (not probed) |
| `/api/games/new` | id, stage_id, home_score, away_score, home_game_report_score, away_game_report_score, is_forfeit, is_practice, is_locked, start_date, start_time, end_date, +8 | — (not probed) |
| `/api/games/edit` | id, stage_id, home_score, away_score, home_game_report_score, away_game_report_score, is_forfeit, is_practice, is_locked, start_date, start_time, end_date, +8 | — (not probed) |
| `/api/games/delete` | id, stage_id, home_score, away_score, home_game_report_score, away_game_report_score, is_forfeit, is_practice, is_locked, start_date, start_time, end_date, +8 | — (not probed) |
| `/api/games/report-score` | — | — (not probed) |
| `/api/game_appearances/edit` | id, game_id, person_id, survey_answer_set_id, is_attending | — (not probed) |
| `/api/game_appearances/new` | id, game_id, person_id, survey_answer_set_id, is_attending | — (not probed) |
| `/api/game_appearances/delete` | id, game_id, person_id, survey_answer_set_id, is_attending | — (not probed) |
| `/api/surveys/clone` | — | — (not probed) |
| `/api/refunds/new` | is_manual_understood, unprocess_purchase_ids, shipping_refund_purchase_ids, payment_purchases, payment_id, skip_refund_api_call, transfer_payment_id, order_number | — (not probed) |
| `/api/refunds/reverse` | — | — (not probed) |
| `/api/transactions/edit` | id, memo, tag_ids | — (not probed) |
| `/api/coupons/new` | id, site_id, organization_id, code, quantity, unit, max_uses, max_uses_per_person, expires, min_age, max_age, gender, +16 | — (not probed) |
| `/api/coupons/edit` | id, site_id, organization_id, code, quantity, unit, max_uses, max_uses_per_person, expires, min_age, max_age, gender, +16 | — (not probed) |
| `/api/coupons/batch` | — | — (not probed) |
| `/api/products/new` | id, accounting_code, age_cutoff, available_until, cost, family_product_id, is_active, is_service_extra, is_shopable, is_registration_excluded, sell_on_network, max_age, +23 | — (not probed) |
| `/api/products/edit` | id, accounting_code, age_cutoff, available_until, cost, family_product_id, is_active, is_service_extra, is_shopable, is_registration_excluded, sell_on_network, max_age, +23 | — (not probed) |
| `/api/products/delete` | id, accounting_code, age_cutoff, available_until, cost, family_product_id, is_active, is_service_extra, is_shopable, is_registration_excluded, sell_on_network, max_age, +23 | — (not probed) |
| `/api/products/edit_family` | — | — (not probed) |
| `/api/membership-tiers/new` | id, organization_id, name, is_network, is_active | — (not probed) |
| `/api/membership-tiers/delete` | id, organization_id, name, is_network, is_active | — (not probed) |
| `/api/membership-tiers/set-rule` | — | — (not probed) |
| `/api/membership-requirement/new` | enforce_site_event_membership_requirements, id, organization_id, product_id, membership_tier_id, roles, include_network | — (not probed) |
| `/api/membership-requirement/delete` | enforce_site_event_membership_requirements, id, organization_id, product_id, membership_tier_id, roles, include_network | — (not probed) |
| `/api/registrations/new` | baggage_group_id, creator_id, division_id, event_id, id, mode_id, origin, paying_registration_id, replaced_registration_id, person_id, role, roles, +6 | — (not probed) |
| `/api/registrations/edit` | baggage_group_id, creator_id, division_id, event_id, id, mode_id, origin, paying_registration_id, replaced_registration_id, person_id, role, roles, +6 | — (not probed) |
| `/api/registrations/validate-step` | — | — (not probed) |
| `/api/registrations/delete` | baggage_group_id, creator_id, division_id, event_id, id, mode_id, origin, paying_registration_id, replaced_registration_id, person_id, role, roles, +6 | — (not probed) |
| `/api/registrations/batch` | — | — (not probed) |
| `/api/registrations/auto-drawt` | — | — (not probed) |
| `/api/registrations/import-team-roster` | — | — (not probed) |
| `/api/registrations/import-teams` | — | — (not probed) |
| `/api/fields/edit` | id, name, surface, page_id, location_id, organization_id, media_item_id, contact_phone_number, website_url | — (not probed) |
| `/api/fields/new` | id, name, surface, page_id, location_id, organization_id, media_item_id, contact_phone_number, website_url | — (not probed) |
| `/api/subfields/new` | id, field_id, label, field_atom_ids | — (not probed) |
| `/api/subfields/edit` | id, field_id, label, field_atom_ids | — (not probed) |
| `/api/subfields/delete` | id, field_id, label, field_atom_ids | — (not probed) |
| `/api/field_atoms/new` | field_id, label | — (not probed) |
| `/api/field_atoms/edit` | field_id, label | — (not probed) |
| `/api/field_atoms/delete` | field_id, label | — (not probed) |
| `/api/team-ratings/edit` | — | — (not probed) |
| `/api/team-ratings/reset` | — | — (not probed) |
| `/api/teams/new` | id, attendance_window, color, contact_email, creator_id, facebook_url, is_event_team, location_id, media_item_id, name, organization_id, school_id, +6 | — (not probed) |
| `/api/teams/edit` | id, attendance_window, color, contact_email, creator_id, facebook_url, is_event_team, location_id, media_item_id, name, organization_id, school_id, +6 | — (not probed) |
| `/api/teams/delete` | id, attendance_window, color, contact_email, creator_id, facebook_url, is_event_team, location_id, media_item_id, name, organization_id, school_id, +6 | — (not probed) |
| `/api/teams/mailing-list` | — | — (not probed) |
| `/api/person-award/edit` | id, person_id, game_id, team_id, award, rank | — (not probed) |
| `/api/person-award/new` | id, person_id, game_id, team_id, award, rank | — (not probed) |
| `/api/person-award/delete` | id, person_id, game_id, team_id, award, rank | — (not probed) |
| `/api/person-note/new` | note, person_id, organization_id, creator_id | — (not probed) |
| `/api/person-note/delete` | note, person_id, organization_id, creator_id | — (not probed) |
| `/api/person-meta/new` | id, name, value, person_id, organization_id | — (not probed) |
| `/api/person-meta/edit` | id, name, value, person_id, organization_id | — (not probed) |
| `/api/person-meta/delete` | id, name, value, person_id, organization_id | — (not probed) |
| `/api/person-meta/batch` | — | — (not probed) |
| `/api/persons/send-message` | — | — (not probed) |
| `/api/persons/edit` | id, birth_date, creator_id, email_address, family_id, family_role, first_name, gender, is_desktop_edit_enabled, is_mobile_edit_enabled, is_opted_in_to_email, is_head_of_household, +13 | — (not probed) |
| `/api/persons/new` | id, birth_date, creator_id, email_address, family_id, family_role, first_name, gender, is_desktop_edit_enabled, is_mobile_edit_enabled, is_opted_in_to_email, is_head_of_household, +13 | — (not probed) |
| `/api/persons/new-family-persons` | — | — (not probed) |
| `/api/persons/edit-family-persons` | — | — (not probed) |
| `/api/persons/request-join-family` | — | — (not probed) |
| `/api/persons/validate` | — | — (not probed) |
| `/api/persons/membership-lookup` | — | — (not probed) |
| `/api/game-actions/new` | id, game_id, action_type, actor_id, target_id, team_id, quantity, sequence_num | — (not probed) |
| `/api/game-actions/edit` | id, game_id, action_type, actor_id, target_id, team_id, quantity, sequence_num | — (not probed) |
| `/api/game-actions/delete` | id, game_id, action_type, actor_id, target_id, team_id, quantity, sequence_num | — (not probed) |
| `/api/game-actions/cumulative-stats` | — | — (not probed) |
| `/api/game-actions/bulk-sumbission` | — | — (not probed) |
| `/api/admin/schedule/timeslots/subfield/new` | — | — (not probed) |
| `/api/admin/schedule/timeslots/subfield/delete` | — | — (not probed) |
| `/api/field_timeslots/new` | id, field_id, event_to_field_id, stage_id, start_date, end_date, start_time, end_time, sunday, monday, tuesday, wednesday, +4 | — (not probed) |
| `/api/field_timeslots/edit` | id, field_id, event_to_field_id, stage_id, start_date, end_date, start_time, end_time, sunday, monday, tuesday, wednesday, +4 | — (not probed) |
| `/api/field_timeslots/delete` | id, field_id, event_to_field_id, stage_id, start_date, end_date, start_time, end_time, sunday, monday, tuesday, wednesday, +4 | — (not probed) |
| `/api/featureFlagEnable` | — | — (not probed) |
| `/api/featureFlagDisable` | — | — (not probed) |
| `/api/memberships/edit` | id, organization_id, product_id, person_id, team_id, purchase_id, start, expiration, is_synced, member_identifier | — (not probed) |
| `/api/memberships/new` | id, organization_id, product_id, person_id, team_id, purchase_id, start, expiration, is_synced, member_identifier | — (not probed) |
