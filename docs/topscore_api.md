# TopScore API Documentation & Developer Guide

**For use with pada.org**  
Version 1.2 | December 2026

> Verified against the live API on 2026-12-09 and re-verified 2026-12-11 with
> `scripts/probe-api.js` (140 documented endpoints; surface unchanged between
> runs — only record counts drift). Raw probe output lives in [`docs/api/`](./api/):
> endpoint list, request parameters, observed response shapes, and a summary.
> Role-specific guidance lives in [`docs/topscore_roles.md`](./topscore_roles.md).

---

## Table of Contents

1. [Overview](#1-overview)
2. [Base URL & Transport](#2-base-url--transport)
3. [Authentication](#3-authentication)
4. [API Request Conventions](#4-api-request-conventions)
5. [API Response Format](#5-api-response-format)
6. [Pagination](#6-pagination)
7. [Embedding Related Data (Fields Parameter)](#7-embedding-related-data-fields-parameter)
8. [Self-Documentation Endpoint](#8-self-documentation-endpoint)
9. [Error Handling](#9-error-handling)
10. [Common API Workflows](#10-common-api-workflows)
11. [Code Examples](#11-code-examples)
12. [TopScore Concepts for Pada.org Developers](#12-topscore-concepts-for-padaorg-developers)
13. [Permission Levels](#13-permission-levels)
14. [Best Practices & Security](#14-best-practices--security)
15. [Testing & Debugging](#15-testing--debugging)
16. [Verified API Map (live probe)](#16-verified-api-map-live-probe)

---

## 1. Overview

The TopScore API (formerly Ultimate Central) is a RESTful JSON API that allows programmatic access to organization data managed in the TopScore platform. It supports two authentication modes: **Basic Authentication** (limited data access) and **OAuth2** (full data access).

The API is self-documenting: every endpoint describes itself via the `/api/help` endpoint.

### Scope Note for PadaHub

The PadaHub mobile companion application uses the TopScore API primarily in **read-only** mode — fetching events, teams, schedules, registrations, and person profiles. The only `POST` operation used by PadaHub is **live score reporting** (captains only). Full API write access (creating events, editing schedules, sending messages, issuing refunds) exists on the platform but is not used by the mobile app; those functions remain on the website.

> **Authentication used by the app:** OAuth2 only. The Basic Auth scheme documented below
> (`auth_token` + `api_csrf`) is still supported by the API, but the mobile app no longer
> implements it. The OAuth `client_id`/`client_secret` live in the `topscore-token` Supabase
> edge function and are never embedded in the app bundle; the app obtains bearer tokens from
> that broker and sends `Authorization: Bearer <access_token>`.

### Key Characteristics

- Accepts `GET` and `POST` requests, returns JSON
- `GET` requests retrieve information (public data by default)
- `POST` requests make changes — e.g., create new events, edit schedules, send messages (always require authentication)
- All requests must be made over SSL
- Two authentication schemes exist: Basic Auth (api_csrf signing, legacy) and OAuth2 (Bearer tokens, used by PadaHub)

### Base Domain for Pada.org

Since most organizations do not have SSL certificates on their custom domains, API requests must use the TopScore platform domain protected by their SSL certificate:

- **API Domain:** `pada.usetopscore.com`
- **Auth Key URL:** `pada.org/u/auth-key` (shows your Client ID and Client Secret for Basic Auth)
- **OAuth Key URL:** `pada.org/u/oauth-key` (shows your OAuth client_id and client_secret)

---

## 2. Base URL & Transport

### Base URL

```
https://pada.usetopscore.com/api/
```

All endpoints are relative to this base URL. In some client configurations (e.g., the PadaHub mobile app), the base URL may be set to `https://pada.usetopscore.com` without the `/api` suffix, and the client appends `/api` to each request path automatically. Verify your setup against your environment configuration.

### SSL Requirement

All API requests **must** be made over HTTPS. Requests over HTTP will fail. Since pada.org does not have its own SSL certificate, all API traffic routes through `pada.usetopscore.com`.

### User Agent

Include a descriptive `User-Agent` header to pass TopScore's bot filters. The platform recommends:

```
User-Agent: TopScore API v1.0.0
```

For PadaHub-specific request tracking, you may use a custom identifier:

```
User-Agent: Pada.org Mobile App/1.0
```

---

## 3. Authentication

> **PadaHub uses OAuth2 only.** The Bearer token is obtained by the
> `topscore-token` Supabase edge function and sent as
> `Authorization: Bearer <access_token>`. The Basic Authentication scheme below
> still exists on TopScore for legacy integrations, but it is **not** used by
> this app: `auth_token`, `api_csrf`, and any HMAC signing must not be
> reintroduced. The `client_id`/`client_secret` live only in Supabase secrets.

### 3.1 Basic Authentication (legacy — not used by PadaHub)

Basic Authentication uses a `client_id` (auth token) and a signed `api_csrf` signature. It is limited in what data it can access.

#### Obtaining Credentials

1. Go to `pada.org/u/auth-key`
2. Note your **Client ID** and **Client Secret**

#### auth_token Parameter

Your Client ID is passed as a query parameter:

```
GET /api/endpoint?auth_token=CLIENT_ID
```

#### api_csrf Signature (Required for POST Requests)

All `POST` requests must be signed with your Client Secret. The signature is computed as follows:

**Step 1:** Gather three values:
- `CLIENT_ID` — your Client ID
- `nonce` — a random string of at least 10 characters
- `timestamp` — current Unix timestamp in seconds (since epoch)

**Step 2:** Compute the HMAC-SHA256 hash, base64url-encoded, using your Client Secret as the key:

```
hmac = base64url_encode(hmac_sha256(CLIENT_ID + nonce + timestamp, CLIENT_SECRET))
```

**Step 3:** Create the final signature:

```
SIGNATURE = base64url_encode(nonce + '|' + timestamp + '|' + hmac)
```

**Step 4:** Pass the signature:

```
POST /api/endpoint?auth_token=CLIENT_ID&api_csrf=SIGNATURE
```

#### Signature Validity

A signature is valid for **1 hour** after creation. After that, it expires and a new signature must be generated.

#### Authentication Test

Test your credentials with the `/api/me` endpoint:

```
GET /api/me?auth_token=CLIENT_ID&api_csrf=SIGNATURE
```

**Response (200 OK):**

```json
{
  "status": 200,
  "count": 1,
  "result": [
    {
      "person_id": 12345,
      "api_csrf_valid": true
    }
  ],
  "errors": []
}
```

- **200 OK** — valid credentials; response includes `person_id` and `api_csrf_valid: true`
- **401 Unauthorized** — `auth_token` is missing or invalid
- **419 Unprocessable Entity** — `auth_token` valid but `api_csrf` is invalid or expired

> **Verified 2026-12-09:** calling `/api/me` with no credentials still returns
> HTTP 200 and the normal envelope, with `person_id: null` and
> `api_csrf_valid: "no"`. Treat `person_id == null` as “not authenticated”
> rather than relying on a 401. The endpoint is a cheap auth probe; it returns
> no roles or permissions.

> **Note:** `GET` requests only validate `auth_token`; `api_csrf` is ignored. Only `POST` requests require both.

### 3.2 OAuth2 Authentication

OAuth2 provides higher security and enables access to more data. Use this for production applications.

#### Obtaining OAuth Credentials

1. Go to `pada.org/u/oauth-key`
2. Note your `client_id` and `client_secret`

#### Step 1: Generate an Access Token (Server Credentials Grant)

Use your OAuth client credentials to obtain an access token:

```bash
curl "https://pada.usetopscore.com/api/oauth/server" \
  -d "grant_type=client_credentials" \
  -d "client_id=YOUR_CLIENT_ID" \
  -d "client_secret=YOUR_CLIENT_SECRET"
```

**Response (verified 2026-12-09 — the token response is NOT wrapped):**

```json
{
  "access_token": "...",
  "expires_in": 3600,
  "token_type": "Bearer",
  "scope": null
}
```

`token_type` is always `"Bearer"` and `expires_in` is seconds until expiry.
The client-credentials token is **connected to the person who owns the OAuth
key**, so `/api/persons/me` with that token returns that person's record.

Errors *are* wrapped:

```json
{
  "status": 401,
  "count": 0,
  "result": [],
  "errors": [{ "message": "invalid_client: ...", "field": "auth_token" }],
  "is_auth": false,
  "action": "api_oauth_server"
}
```

`is_auth` and `action` also appear on other non-2xx responses (for example
`/api/persons/me` → 403 `You are not a person.`), so error handling should
tolerate extra top-level keys.

#### Step 2: Login as a User (Password Grant)

To act on behalf of a specific user, POST their credentials along with your OAuth client credentials:

```bash
curl "https://pada.usetopscore.com/api/oauth/server" \
  -d "grant_type=password" \
  -d "client_id=YOUR_CLIENT_ID" \
  -d "client_secret=YOUR_CLIENT_SECRET" \
  -d "username=user@pada.org" \
  -d "password=USER_PASSWORD"
```

> **Note:** The `username` and `password` here are the **end user's** TopScore account credentials (the person logging in), not your OAuth client credentials. This grant should only be used server-side — never embed this flow in client-side code.

**Response:**

```json
{
  "status": 200,
  "count": 1,
  "result": [
    {
      "access_token": "...",
      "token_type": "Bearer",
      "expires_in": 3600
    }
  ],
  "errors": []
}
```

**No refresh token (verified 2026-12-10).** The password grant returns only
`access_token`, `token_type` and `expires_in`; there is no `refresh_token`, and
posting `grant_type=refresh_token` to the OAuth server fails upstream with 401
`api_oauth_server`. A user session therefore cannot be renewed with OAuth — it
must replay the password grant. The app does this with a biometric-gated
credential envelope (`services/sessionCredentials.ts`); see
`services/auth.ts#silentReauthenticate`.

#### Step 3: Use the Access Token

Pass the access token in the `Authorization` header on all subsequent requests:

```bash
curl "https://pada.usetopscore.com/api/persons/me" \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

The access token expires after the `expires_in` value returned in the token response (re-request a new token before it expires).

#### Verified identity payload

| Endpoint | Anonymous | With Bearer |
|----------|-----------|-------------|
| `GET /api/me` | `200`, `person_id: null` | `200`, `person_id: <id>`, `api_csrf_valid: "no"` |
| `GET /api/persons/me` | `403 You are not a person.` | `200`, full person record |

`/api/persons/me` returns the person **object** (not an array) and it is
self-documenting only as `not available` in `/api/help`. Its observed fields are
listed in [`docs/api/PROBE_SUMMARY.md`](./api/PROBE_SUMMARY.md) and summarised in
[`docs/topscore_roles.md`](./topscore_roles.md). Two facts matter for
authorization:

- The payload contains **no `role`, `site_permissions`, `org_permissions`, or
  `is_admin` field**. The only capability signals are
  `is_desktop_edit_enabled` and `is_mobile_edit_enabled`.
- `/api/persons/me` already embeds the person's `teams`, but the embedded team
  objects carry **no membership role**.

---

## 4. API Request Conventions

### HTTP Methods

| Method | Purpose | Auth Required |
|--------|---------|---------------|
| `GET` | Retrieve data (list or single record) | Optional (data limited without auth) |
| `POST` | Create or modify data | Always required |

> **Note:** The TopScore API only supports `GET` and `POST` methods. There are no `PUT`, `PATCH`, or `DELETE` endpoints. All modifications (edits, updates, deletions) are performed via `POST`.

### Query Parameters for GET Requests

| Parameter | Default | Max | Description |
|-----------|---------|-----|-------------|
| `page` | `1` | — | Page number |
| `per_page` | `10` | `100` | Results per page |

### Example GET Request with Pagination

```
GET https://pada.usetopscore.com/api/events?page=2&per_page=50&auth_token=CLIENT_ID
```

### URL Encoding

All query parameter values must be URL-encoded. Spaces become `%20`, special characters are encoded accordingly.

---

## 5. API Response Format

Every API response is a JSON object with a consistent structure.

### Response Schema

```json
{
  "status": 200,
  "count": 42,
  "result": [ ... ],
  "errors": []
}
```

### Fields

| Field | Type | Description |
|-------|------|-------------|
| `status` | integer | HTTP status code (matches the actual HTTP response). `2xx` = success, `4xx` = client error, `5xx` = server error |
| `count` | integer | Total number of results matching the query. May differ from `result.length` due to pagination |
| `result` | array | Array of result objects. Empty if an error occurred |
| `errors` | array | Array of error objects. Each error has `message`, `field`, and `data` |

### Error Object Schema

```json
{
  "message": "Human-readable error description",
  "field": "api_field_name",
  "data": { ... }
}
```

- `message` — always present, describes the error
- `field` — the API field related to the error, or `null` if the error is general
- `data` — additional error context, or `null`

---

## 6. Pagination

All `GET` responses are paginated.

### Parameters

| Parameter | Default | Maximum | Description |
|-----------|---------|---------|-------------|
| `page` | `1` | — | Page number to retrieve |
| `per_page` | `10` | `100` | Number of results per page |

### Example

```
GET /api/events?page=3&per_page=25
```

### Understanding Count vs Result Length

`count` reflects the **total** number of matching records across all pages. `result.length` reflects the number of records on the current page. Always use `count` to determine if more pages exist:

```python
total_pages = ceil(count / per_page)
```

---

## 7. Embedding Related Data (Fields Parameter)

By default, responses return data only for the primary model requested. Use the `fields` parameter to embed related data.

### Simple Fields (Array Format)

Request additional related models as an array of model names:

```
GET /api/registrations?fields[]=Person&fields[]=Team
```

### Nested Fields (Associative Array Format)

Request deeply nested relations using an associative array:

```
GET /api/registrations?fields[]=Person&fields[]=Team&fields[Event]=Location&fields[Purchase]=Transaction
```

### Example

To list registrations including the person, team, event location, and purchase transaction details:

```
fields[]=Person&fields[]=Team&fields[Event]=Location&fields[Purchase][]=Transaction&fields[Purchase][]=Product
```

### What Fields Are Available

Use the `/api/help` endpoint to see the request parameters each endpoint accepts.

Verified on 2026-12-09 and re-verified 2026-12-11:

| Embed | Works on | Notes |
|-------|----------|-------|
| `fields[]=Divisions` | `/api/events` | plural; adds a `Divisions` array |
| `fields[]=Location` | `/api/events` | adds a `Location` object |
| `fields[]=Division` | `/api/events` | `403 Division may not be requested.` |
| `fields[]=Roster` | `/api/teams/show` | `403 Roster may not be requested.` |

Embed names are case-sensitive and singular/plural matters. `/api/help` does not
document them, so verify against a live response before relying on one.

---

## 8. Self-Documentation Endpoint

Every endpoint is self-documenting. Use the help endpoint to explore.

### Full Documentation

```
GET /api/help
```

Returns documentation for all available endpoints. No authentication is
required: the live listing returned **140 method/path pairs** on 2026-12-09
(re-verified 2026-12-11, unchanged).

### Single Endpoint Documentation

```
GET /api/help?endpoint=/api/events
```

Returns the request parameters the endpoint accepts.

The committed raw listing lives at [`docs/api/endpoints.help.json`](./api/endpoints.help.json)
(raw) and [`docs/api/ENDPOINTS.md`](./api/ENDPOINTS.md) (human-readable map of
all 140 method/path pairs with parameters and anonymous status). The
per-endpoint `fields` specs are in [`docs/api/endpoint.schemas.json`](./api/endpoint.schemas.json).

### Documentation Response Example (verified shape)

```json
{
  "action": "api_help",
  "status": 200,
  "count": 1,
  "result": [
    {
      "endpoint": "/api/events",
      "method": "GET, OPTIONS",
      "help_url": "https://pada.usetopscore.com/api/help?endpoint=%2Fapi%2Fevents",
      "fields": {
        "id": ["id", "optional", "may be a single integer, an array of integers, or a string of integers separated by commas"],
        "event_status": ["optional", "one of: (registering|happening)", "multiple choices allowed"],
        "per_page": ["integer", "optional", "between 1 and 100"]
      }
    }
  ],
  "errors": []
}
```

Important limits of `/api/help`:

- The `fields` key describes **request parameters only** — never the response
  body or embeddable relations. Example: `/api/teams` documents the full
  `registration_role` filter vocabulary
  (`admin|assistant coach|captain|chaperone|coach|coordinator|player|spirit captain|staff|sub|volunteer`,
  case-sensitive) but says nothing about the (nonexistent) `my_membership` embed.
- It does **not** list embeddable relations; the working embeds were found by
  probing (`fields[]=Divisions`, `fields[]=Location`).
- `/api/help?endpoint=/api/persons/me` returns `"fields": "not available"`,
  so the self-doc cannot describe the current-user payload.
- `?model=person` is ignored and returns the full 140-endpoint list (re-verified 2026-12-11).

**Always use `/api/help` as your primary reference when building against the API.** Endpoint capabilities change over time; the self-doc endpoint always reflects the current state.

---

## 9. Error Handling

### HTTP Status Codes

| Code | Meaning |
|------|---------|
| `200` | Success |
| `400` | Bad Request — malformed request syntax |
| `401` | Unauthorized — missing or invalid auth token |
| `403` | Forbidden — authenticated but lacks permission |
| `404` | Not Found — resource does not exist |
| `419` | Unprocessable Entity — auth token valid but CSRF signature invalid or expired (Basic Auth only) |
| `422` | Unprocessable Entity — validation errors |
| `429` | Too Many Requests — rate limit exceeded |
| `500` | Internal Server Error — TopScore server error |

### Handling Errors in Code

```python
import requests

def api_get(endpoint, **kwargs):
    response = requests.get(
        f"https://pada.usetopscore.com/api{endpoint}",
        headers={"User-Agent": "Pada.org App/1.0"},
        **kwargs
    )
    data = response.json()

    if data["status"] >= 400:
        for error in data["errors"]:
            print(f"Error: {error['message']} (field: {error['field']})")
        return None

    return data["result"]

# Usage
events = api_get("/events", params={"auth_token": CLIENT_ID})
```

### Rate Limiting

TopScore may impose rate limits on API requests. If you receive a `429` response:

- Wait before retrying (exponential backoff recommended)
- Cache responses where possible to reduce request volume
- Contact TopScore support if rate limits are consistently problematic

---

## 10. Common API Workflows

All examples use OAuth2 (`Authorization: Bearer …`). Basic Auth examples were
removed because PadaHub does not use that scheme.

### Workflow 1: List Events

```bash
# Public (returns events; person rows inside remain redacted)
curl "https://pada.usetopscore.com/api/events?per_page=20"

# Authenticated
curl "https://pada.usetopscore.com/api/events?per_page=20" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

### Workflow 2: Get Event Details with Related Data

```bash
curl "https://pada.usetopscore.com/api/events?id=EVENT_ID&fields[]=Divisions&fields[]=Location" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

### Workflow 3: List Registrations for an Event

```bash
curl "https://pada.usetopscore.com/api/registrations?event_id=EVENT_ID" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

Coordinator/admin only (`403 Coordinators and admins only.` otherwise). This is
the only endpoint that exposes per-person `role`/`roles`.

### Workflow 4: Create a Registration (POST)

> **Note:** PadaHub does not use this workflow. The mobile app is read-only; registration is done through the website. This workflow is documented for completeness.

```bash
curl -X POST "https://pada.usetopscore.com/api/registrations/new" \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -d "event_id=EVENT_ID" \
  -d "person_id=PERSON_ID"
```

### Workflow 5: Get the Current Person

```bash
curl "https://pada.usetopscore.com/api/persons/me" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

Returns a single person object (not an array), including embedded `teams` but no
role. Path-style `/api/persons/{id}` returns `404`.

### Workflow 6: List Teams

```bash
# event_id, person_id, slug, or id is required
curl "https://pada.usetopscore.com/api/teams?event_id=EVENT_ID" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

Team payloads carry no `my_membership` or `captain_id`; `fields[]=Roster` is
rejected with `403 Roster may not be requested.`

### Workflow 7: Get Schedule/Game Results

```bash
# There is no /api/schedule endpoint (404).
curl "https://pada.usetopscore.com/api/games?event_id=EVENT_ID" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

### Workflow 8: User Login Flow (OAuth2)

```python
import requests

def oauth_login(email, password, client_id, client_secret):
    response = requests.post(
        "https://pada.usetopscore.com/api/oauth/server",
        data={
            "grant_type": "password",
            "client_id": client_id,
            "client_secret": client_secret,
            "username": email,
            "password": password
        }
    )
    data = response.json()
    return data["access_token"]
```

---

## 11. Code Examples

> The Basic Auth examples in 11.1 are legacy reference only — PadaHub uses the
> OAuth2 examples (11.2–11.4). Bearer requests do not need `auth_token` or
> `api_csrf`.

### 11.1 Python — Basic Auth GET (legacy)

```python
import requests
import time
import hmac
import hashlib
import base64
import random
import string
import json

BASE_URL = "https://pada.usetopscore.com/api"
CLIENT_ID = "your_client_id"
CLIENT_SECRET = "your_client_secret"

def generate_csrf_signature(client_id, client_secret):
    nonce = ''.join(random.choices(string.ascii_letters + string.digits, k=20))
    timestamp = int(time.time())
    message = client_id + nonce + str(timestamp)
    signature = base64.urlsafe_b64encode(
        hmac.new(
            client_secret.encode(),
            message.encode(),
            hashlib.sha256
        ).digest()
    ).decode()
    inner = f"{nonce}|{timestamp}|{signature.decode()}"
    return base64.urlsafe_b64encode(inner.encode()).decode()

def api_get(endpoint, params=None):
    params = params or {}
    params["auth_token"] = CLIENT_ID
    resp = requests.get(f"{BASE_URL}{endpoint}", params=params,
                        headers={"User-Agent": "Pada.org App/1.0"})
    return resp.json()

def api_post(endpoint, data=None):
    data = data or {}
    data["auth_token"] = CLIENT_ID
    data["api_csrf"] = generate_csrf_signature(CLIENT_ID, CLIENT_SECRET)
    resp = requests.post(f"{BASE_URL}{endpoint}", data=data,
                         headers={"User-Agent": "Pada.org App/1.0"})
    return resp.json()

# List events
events = api_get("/events", {"per_page": 20})
for event in events["result"]:
    print(event["name"], event.get("start_date"))
```

### 11.2 Python — OAuth2

```python
import requests

BASE_URL = "https://pada.usetopscore.com/api"
CLIENT_ID = "your_oauth_client_id"
CLIENT_SECRET = "your_oauth_client_secret"

def get_access_token():
    resp = requests.post(
        f"{BASE_URL}/oauth/server",
        data={
            "grant_type": "client_credentials",
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET
        }
    )
    return resp.json()["result"][0]["access_token"]

def api_oauth_get(endpoint, token, params=None):
    resp = requests.get(
        f"{BASE_URL}{endpoint}",
        params=params,
        headers={
            "Authorization": f"Bearer {token}",
            "User-Agent": "Pada.org App/1.0"
        }
    )
    return resp.json()

# Get current user
token = get_access_token()
me = api_oauth_get("/persons/me", token)
print(me["result"][0]["person_id"])
```

### 11.3 JavaScript/Node.js — OAuth2

```javascript
const BASE_URL = 'https://pada.usetopscore.com/api';
const CLIENT_ID = 'your_oauth_client_id';
const CLIENT_SECRET = 'your_oauth_client_secret';

async function getAccessToken() {
  const resp = await fetch(`${BASE_URL}/oauth/server`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET
    })
  });
  const data = await resp.json();
  return data.result[0].access_token;
}

async function apiGet(endpoint, token, params = {}) {
  const url = new URL(`${BASE_URL}${endpoint}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const resp = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'User-Agent': 'Pada.org App/1.0'
    }
  });
  return resp.json();
}

// Usage
const token = await getAccessToken();
const events = await apiGet('/events', token, { per_page: 20 });
console.log(events.result);
```

### 11.4 cURL Examples

**List events:**

```bash
curl "https://pada.usetopscore.com/api/events?per_page=10" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

**Get event details with an embed:**

```bash
curl "https://pada.usetopscore.com/api/events?id=EVENT_ID&fields[]=Location" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

**Create a registration (POST):**

```bash
curl -X POST "https://pada.usetopscore.com/api/registrations/new" \
  -H "Authorization: Bearer ACCESS_TOKEN" \
  -d "event_id=123" \
  -d "person_id=456"
```

**Auth probe:**

```bash
curl "https://pada.usetopscore.com/api/me" -H "Authorization: Bearer ACCESS_TOKEN"
```

---

## 12. TopScore Concepts for Pada.org Developers

Understanding these TopScore platform concepts is essential for working with the API effectively.

### 12.1 Organizations & Sites

TopScore supports multiple sites under a single organization. Pada.org is one site. If Pada expands to sub-organizations (e.g., regional chapters), each may be a separate site with its own API credentials.

### 12.2 Persons (User Accounts)

Every user — players, coaches, parents, administrators — is a **Person** record. Persons have:
- Profile information (name, email, phone, date of birth, gender)
- Account credentials (email/password)
- Family links (for youth accounts managed by parents)
- Privacy settings (youth accounts have restricted public visibility)

### 12.3 Teams & Rosters

- **Active Roster** — players currently participating in running events
- **Standing Roster** — the official, persistent roster for a team across events
- **Event-Only Teams** — temporary teams created for a specific event, not intended for recurring participation

Team member roles include: Player, Captain, Coach, Assistant Coach, Admin, Chaperone, Volunteer, Staff.
TopScore groups them into team-admin roles (Captain, Coach, Assistant Coach, Admin — may edit the team), playing roles (Player, Captain — count toward roster limits), coach roles (Coach, Assistant Coach), and no-permission roles (Chaperone, Volunteer, Staff). See [`docs/topscore_roles.md`](./topscore_roles.md).

### 12.4 Events

Events are the core organizing entity. An event can be:
- A tournament
- A season/league
- A camp or clinic
- A tryout

Events have:
- Registration periods (open/close dates)
- Divisions (age/gender groupings, e.g., "U20 Open", "Women's")
- Groups (internal team groupings for scheduling)
- Locations and schedule blocks
- Registration products and pricing tiers

### 12.5 Registrations

A **Registration** links a Person to an Event. It captures:
- Which event and division
- Which team (if any)
- Payment status
- Waiver status
- Registration status (started, complete, cancelled, etc.)

### 12.6 Schedules & Game Results

TopScore manages:
- Schedule blocks (time slots on fields/courts)
- Games/matches with team matchups
- Scores reported by Score Reporters or Coordinators
- Standings and rankings (using TrueSkill rating system)
- MVP voting (if enabled for the event)

### 12.7 Products & Commerce

TopScore has an e-commerce layer:
- **Memberships** — recurring products with tiered access
- **Event Registration Products** — priced by division, early bird discounts
- **Store Products** — merchandise, tickets, etc.
- Payment methods: credit card (online), cash, check
- Refunds handled by Trusted Admins

### 12.8 Waivers

Digital waivers are attached to events and products. A registration is not complete until the waiver is signed. Signed waivers are legally binding.

### 12.9 Mailing Lists

Organizations can create mailing lists for targeted communication. API access may allow reading/subscribing to mailing lists.

### 12.10 Family Accounts

Family accounts link adult and youth accounts. Adults can:
- Register youth for events
- Pay on their behalf
- Sign waivers for them
- Manage their profiles

This is important for pada.org's youth ultimate programs.

---

## 13. Permission Levels

TopScore has a layered permissions model. When accessing the API:

> **Verified 2026-12-09:** these level names are **UI concepts**. The API does not
> return a permission name, role, or `is_admin` flag on `/api/persons/me`. The only
> capability signals are `is_desktop_edit_enabled` and `is_mobile_edit_enabled`;
> team membership roles are coordinator-only via `/api/registrations`. See
> [`docs/topscore_roles.md`](./topscore_roles.md).

Detailed semantics (from TopScore's admin UI copy; the API itself exposes none
of these names):

| Permission Level | Can do | API Access |
|-----------------|--------|------------|
| **Account Holder** | Email/password in the system, no special privileges (nearly everyone) | Basic read of public data; cannot modify |
| **Editor** | Everything an Account Holder can do, plus editing site content (blog posts, pages, images). Cannot edit event pages unless marked Coordinator of that event | Edit site content; cannot manage events unless coordinator |
| **Score Reporter** | View and report game results as if they were an event coordinator | Report game results |
| **Coordinator** | Manage and edit all aspects of the events they are specified as Coordinator of; manage media they uploaded. Cannot edit financial transactions or issue refunds | Full event management; cannot edit financial transactions |
| **Lite Admin** | Edit any content on pages, add/edit events, manage and view people, create mailing lists, nearly everything else on a site. Cannot edit financial transactions or issue refunds; barred from other sensitive financial actions | Broad site access; cannot edit financials or issue refunds |
| **Admin** | Everything Lite Admins can, plus issue refunds. Cannot update the financial settings of a site | Full access except financial settings |
| **Trusted Admin** | Everything above, plus change/edit/view all financial transactions, issue refunds, and update the financial settings of a site | Complete access including financials, refunds, settings |

TopScore also expects permission checks to happen on app load, not only at
login — role assignments can change at any time. PadaHub does this by
re-seeding the caller's roles at every login (`sync-my-roles`).

For API access:
- **Basic Auth** is legacy and not used by PadaHub
- **OAuth2 with an admin user's token** provides the most complete API access
- Only admins can access financial endpoints and issue refunds via API

Organization-level permissions (Admin/Trusted Admin) can be assigned across all sites in an organization via **Admin > Settings > Organization**.

---

## 14. Best Practices & Security

### General

1. **Always use HTTPS** — never make API requests over plain HTTP
2. **Use OAuth2 for production** — Basic Auth is limited and less secure
3. **Protect your Client Secret / OAuth credentials** — treat them like passwords
4. **Rotate credentials** if you suspect compromise
5. **Never embed secrets in client-side JavaScript** — only server-side code should hold secrets
6. **Store credentials in environment variables** — never hardcode

### Request Design

7. **Use the `fields` parameter** to fetch only what you need — reduces payload size
8. **Implement pagination correctly** — use `count` to calculate total pages, not `result.length`
9. **Cache responses** where data doesn't change frequently (events, schedules)
10. **Respect rate limits** — implement exponential backoff on `429` responses

### Signature & Token Management

11. **Regenerate CSRF signatures** for each POST request; they expire after 1 hour
12. **Track access token expiry** — re-request before making authenticated calls with an expired token
13. **Use a nonce of at least 10 random characters** for CSRF signatures

### Error Handling

14. **Always check `data["status"]`** before processing `data["result"]`
15. **Log errors** with the full error object including `message`, `field`, and `data`
16. **Distinguish between 401/419** — 401 means bad token, 419 means expired signature

---

## 15. Testing & Debugging

### Discovering Available Endpoints

The API is self-documenting. Always start by exploring:

```bash
# /api/help is public — no auth needed
curl "https://pada.usetopscore.com/api/help"

# Request parameters for a specific endpoint
curl "https://pada.usetopscore.com/api/help?endpoint=/api/events"
```

### Testing Authentication

**OAuth2 (what PadaHub uses):**

```bash
curl "https://pada.usetopscore.com/api/persons/me" \
  -H "Authorization: Bearer ACCESS_TOKEN"
```

- `200` → token is valid; the body is the person object
- `403 You are not a person.` → token missing or not user-scoped

**Basic Auth (legacy):**

```bash
curl "https://pada.usetopscore.com/api/me?auth_token=CLIENT_ID&api_csrf=SIGNATURE"
```

- `200` + `api_csrf_valid: true` → credentials are valid

### Test Your Signature Generation

Use a minimal signature first to confirm the algorithm:

```python
import hmac, hashlib, base64, time, random, string

def make_signature(client_id, client_secret):
    nonce = ''.join(random.choices(string.ascii_letters, k=20))
    ts = int(time.time())
    msg = client_id + nonce + str(ts)
    h = base64.urlsafe_b64encode(hmac.new(
        client_secret.encode(), msg.encode(), hashlib.sha256
    ).digest()).decode()
    inner = f"{nonce}|{ts}|{h}"
    return base64.urlsafe_b64encode(inner.encode()).decode()

sig = make_signature("my_client_id", "my_client_secret")
print(f"Signature: {sig}")
print(f"Timestamp used: {int(time.time())}")
```

### Local Dev with Postman / Insomnia

Import the OpenAPI spec (if available) or manually configure:
- Base URL: `https://pada.usetopscore.com/api`
- Auth: Bearer token or query parameters as described above
- Response wrapper: check `status`, read from `result`

---

## 16. Verified API Map (live probe)

Probed on **2026-12-09** and re-probed on **2026-12-11** (surface unchanged:
same 140 method/path pairs; only record counts drift) with
[`scripts/probe-api.js`](../scripts/probe-api.js).
Raw output is committed under [`docs/api/`](./api/):

| File | Contents |
|------|----------|
| `ENDPOINTS.md` | Every documented endpoint, parameters, anonymous status |
| `PROBE_SUMMARY.md` | Each probe with HTTP status, count, and observations |
| `response.shapes.json` | Observed response shapes (types only, no values) |
| `response.keys.json` | Flattened key list per probe |
| `endpoint.schemas.json` | Request parameters from `/api/help?endpoint=…` |
| `endpoints.help.json` | Raw `/api/help` listing |
| `get.sweep.json` | Anonymous `GET` sweep across all 49 read endpoints |

Re-run with a user token to capture user-scoped shapes:

```bash
TOPSCORE_ACCESS_TOKEN=... node scripts/probe-api.js
```

### 16.1 Envelope and routing

- Success responses are `{ action, status, count, result, errors }`.
- `result` is an **object** for `/api/persons/me` and `games/filter_variables`,
  an array for list endpoints, and `[]` on errors.
- Non-2xx responses add `is_auth` and `action`, and `count` is `0`.
- Single resources are query-parameter lookups. `GET /api/events/100000` and
  `GET /api/teams/1` return `404 API endpoint not found.`; use
  `/api/events?id=100000`.
- `GET /api/teams` with no filter is `400 Must provide at least one of: id,
  event_id, person_id, slug`.

### 16.2 Embedding related data

`fields[]` is case-sensitive and plural:

| Embed | Endpoint | Result |
|-------|----------|--------|
| `fields[]=Divisions` | `/api/events` | `200`, adds a `Divisions` array |
| `fields[]=Location` | `/api/events` | `200`, adds a `Location` object |
| `fields[]=Division` | `/api/events` | `403 Division may not be requested.` |
| `fields[]=Roster` | `/api/teams/show` | `403 Roster may not be requested.` |

### 16.3 Persons, rosters, and roles

The probe answers the role question directly:

- `GET /api/persons/me` returns a person object with 23 top-level fields
  plus embedded `teams`. It contains **no `role`**, no `site_permission(s)`,
  no `org_permissions`, and no `is_admin`. Only
  `is_desktop_edit_enabled` / `is_mobile_edit_enabled` indicate capability.
- Teams returned by `/api/teams`, `/api/teams/show`, and the `teams` embedded in
  `/api/persons/me` have **no `my_membership` and no `captain_id`**. The
  membership role is not exposed by any team endpoint.
- The roster endpoint is `/api/persons?team_id=…&event_id=…`. It returns
  **person objects** (`first_name`, `last_name`, `gender`, `images`, …) — not
  registration rows — so it carries **no role and no jersey number**.
- Registration roles exist only on `/api/registrations`, which is
  `403 Coordinators and admins only.` for other users.

Role vocabulary used by the `role` / `registration_role` / `roles` filters:

```
admin | assistant coach | captain | chaperone | coach | coordinator |
player | spirit captain | staff | sub | volunteer
```

TopScore spells roles with **spaces**. Normalize before comparing
(`lib/roles.ts` maps `assistant coach` → `assistant_coach`).

Consequences for PadaHub:

- Team roles come from the Supabase `team_members` mirror
  (`fetchMyTeamRoles` in `services/api/teams.ts`), merged into teams with
  `withTeamRoles`.
- Site-level capability comes from `is_desktop_edit_enabled` /
  `is_mobile_edit_enabled` on `/api/persons/me`.
- The authoritative role check stays server-side in
  `supabase/functions/create-announcement`.
- Anonymous `/api/persons` returns real `count` values but **redacts every row**
  (`result: []`), so presence/absence cannot be inferred from rows alone.

### 16.4 Verified response fields (highlights)

| Endpoint | Notable fields |
|----------|----------------|
| `/api/events` | `id`, `name`, `start`, `end`, `status`, `slug`, `sport_id`, `site_id`, `organization_id`, `roster_view_mode`, `reg_open`, `reg_close`, `images` |
| `/api/divisions` | `id`, `event_id`, `name`, `full_name`, `gender`, `min_age`, `max_age`, `team_cap`, `uses_teams` |
| `/api/teams` | `id`, `name`, `slug`, `division_name`, `status`, `is_event_team`, `images` |
| `/api/games` | `id`, `event_id`, `HomeTeam`, `AwayTeam`, `home_score`, `away_score`, `field_name`, `start_date`, `start_time`, `status`, `is_played`, `stage_name` |
| `/api/events/final_standings` | keyed by division id → `{ id, title, subtitle, teams[] }`; teams carry `place`, `games_pending`, `thumb_url` |
| `/api/fields` | `id`, `name`, `surface`, `location_id`, `page_id`, `slug` |
| `/api/games/filter_variables` | `teams`, `fields`, `stages`, `fieldReservations` keyed by id |
| `/api/tags` | `id`, `name` (sometimes numeric), `organization_id`, `images` |
| `/api/me` | `person_id`, `api_csrf_valid` |

### 16.5 Anonymous status of read endpoints

Anonymous `GET` sweep result: 20 × `200`, 5 × `404`, 4 × `403`, 4 × `400`,
2 × `401`.

- `200`: `/api/help`, `/api/me`, `/api/events`, `/api/tags`, `/api/games`,
  `/api/products`, `/api/schools`, `/api/field_reservations`,
  `/api/baggage_groups` (plus the parameterised probes in
  `PROBE_SUMMARY.md`).
- `401`: `/api/persons` (no params), `/api/surveys`, `/api/subscriptions`,
  `/api/transactions`, `/api/coupons`.
- `403`: `/api/persons/me`, `/api/registrations`, `/api/teams/show?fields[]=Roster`,
  `/api/events?fields[]=Division`.
- `404`: path-style lookups (`/api/events/{id}`, `/api/persons/{id}`,
  `/api/teams/{id}`), `/api/schedule`, and `*/show` without a matching id.

### 16.6 Error phrases worth matching

| Message | Meaning |
|---------|---------|
| `You are not a person.` | `/api/persons/me` without a user token |
| `Authentication required.` | Endpoint needs any authenticated caller |
| `Coordinators and admins only.` | Caller authenticated but lacks the permission |
| `Must provide at least one of: …` | Missing a required filter |
| `X may not be requested.` | Invalid `fields[]` embed name |
| `API endpoint not found.` | Wrong route style (usually `/{id}`) |

---

## Appendix A: Quick Reference

### Base URL

```
https://pada.usetopscore.com/api/
```

### Common Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/me` | GET | Auth probe, returns `person_id` (null when anonymous) |
| `/api/oauth/server` | POST | Generate OAuth2 access token |
| `/api/help` | GET | Full API documentation (140 method/path pairs) |
| `/api/help?endpoint=X` | GET | Request parameters for one endpoint |
| `/api/events` | GET | List events |
| `/api/events?id=X` | GET | Event details (path form `/{id}` is 404) |
| `/api/events/final_standings` | GET | Event standings |
| `/api/divisions` | GET | Divisions for an event |
| `/api/teams` | GET | List teams (`id`, `event_id`, `person_id`, or `slug` required) |
| `/api/teams/show` | GET | Single team |
| `/api/games` | GET | List games |
| `/api/games/show` | GET | Single game |
| `/api/game_appearances` | GET | Game appearances |
| `/api/persons` | GET | List persons/rosters (rows require auth) |
| `/api/persons/me` | GET | Current authenticated person |
| `/api/fields` | GET | Fields for an event |
| `/api/registrations` | GET/POST | Registrations (coordinators/admins only) |

The full live map — every documented endpoint, its parameters, and its
anonymous status — is in [`docs/api/ENDPOINTS.md`](./api/ENDPOINTS.md).

### Response Wrapper

```json
{
  "status": 200,
  "count": 0,
  "result": [],
  "errors": []
}
```

### Pagination Defaults

- `page`: 1
- `per_page`: 10
- `per_page` max: 100

---

## Appendix B: Glossary

| Term | Definition |
|------|------------|
| **TopScore** | The platform (formerly Ultimate Central) used by pada.org for event management, registration, scheduling, and member management |
| **api_csrf** | A signed request signature using HMAC-SHA256 for Basic Auth POST requests |
| **auth_token** | A user's Client ID, used to identify the caller in Basic Auth |
| **access_token** | The OAuth2 Bearer token returned by `/api/oauth/server`; used to authenticate requests via the `Authorization: Bearer` header |
| **oauth_token** | Informal name for the OAuth2 `access_token` (used in some parts of this spec) |
| **TrueSkill** | Microsoft's rating system used by TopScore to rank teams/players |
| **Registration** | A record linking a Person to an Event |
| **Standing Roster** | A team's persistent official roster across events |
| **Active Roster** | A team's roster for currently running events |
| **Event-Only Team** | A temporary team created for a specific event |
| **Trusted Admin** | The highest permission level in TopScore; can access all features including financials |

---

## Appendix C: Useful URLs for Pada.org

| Purpose | URL |
|---------|-----|
| TopScore Platform | https://pada.usetopscore.com |
| Basic Auth Credentials | https://pada.org/u/auth-key |
| OAuth2 Credentials | https://pada.org/u/oauth-key |
| API Self-Documentation | https://pada.usetopscore.com/api/help |
| TopScore Support | https://help.ultimatecentral.com/support/home |
| Privacy Policy | https://usetopscore.com/privacy-policy |

---

## Changelog

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | July 2026 | Initial documentation for pada.org integration |
| 1.1 | December 2026 | Live probe of all 140 endpoints; OAuth-only auth section; verified identity/permission payloads; corrected endpoint paths and response envelopes; added §16 and `docs/api/` map |
| 1.2 | December 2026 | Re-probed live API (surface unchanged); detailed site permission levels and on-load role checks; `/api/help?model=` confirmed ignored; documented role-brief verification status (see `docs/topscore_roles.md`) |