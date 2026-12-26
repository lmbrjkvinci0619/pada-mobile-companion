// Cloudflare Worker entrypoint for pada-api.
//
// Routes every former Supabase Edge Function at `POST /v1/<name>`, plus the
// new `feedback`, `announcement-reads`, and `announcement-signals` endpoints.
// A tiny `/health` GET is available for smoke checks and the scheduled export
// runs the cron maintenance sweeps.

import type { Env, ExecutionContext } from "./types.ts";
import { configureRuntime } from "./shared/runtime.ts";
import { jsonResponse, optionsResponse } from "./shared/cors.ts";
import { isApiKeyAuthorized } from "./shared/http.ts";
import { handleTopScoreToken } from "./routes/token.ts";
import { handleNotifyUrgentAnnouncement } from "./routes/notify.ts";
import {
  handleMeBootstrap,
  handleSyncMyRoles,
  handleSyncTeamMembers,
  handleUserCapabilities,
} from "./routes/roles.ts";
import {
  handleAnnouncementReads,
  handleAnnouncementSignals,
  handleCreateAnnouncement,
  handleFeedback,
  handleListAnnouncements,
  handleManageAnnouncement,
} from "./routes/announcements.ts";
import { handleHomeBootstrap } from "./routes/home.ts";
import { handleTopScoreCache } from "./routes/cache.ts";
import { handlePadaPages } from "./routes/pages.ts";
import { handlePerfLog } from "./routes/perf.ts";
import { handleRegisterPushToken, handleUserPreferences } from "./routes/user.ts";
import { runScheduled, type ScheduledControllerLike } from "./scheduled.ts";

export type RouteHandler = (
  req: Request,
  env: Env,
  ctx: ExecutionContext,
) => Promise<Response>;

export const ROUTES: Record<string, RouteHandler> = {
  "create-announcement": handleCreateAnnouncement,
  "manage-announcement": handleManageAnnouncement,
  "list-announcements": handleListAnnouncements,
  "notify-urgent-announcement": handleNotifyUrgentAnnouncement,
  "sync-team-members": handleSyncTeamMembers,
  "sync-my-roles": handleSyncMyRoles,
  "me-bootstrap": handleMeBootstrap,
  "user-capabilities": handleUserCapabilities,
  "user-preferences": handleUserPreferences,
  "register-push-token": handleRegisterPushToken,
  "home-bootstrap": handleHomeBootstrap,
  "topscore-cache": handleTopScoreCache,
  "topscore-token": handleTopScoreToken,
  "pada-pages": handlePadaPages,
  "perf-log": handlePerfLog,
  "feedback": handleFeedback,
  "announcement-reads": handleAnnouncementReads,
  "announcement-signals": handleAnnouncementSignals,
};

// Routes that enforce their own service-to-service credentials (notify secret /
// SERVICE_SECRET) instead of the app API key. Everything else requires a valid
// key in `API_KEYS` at the router boundary, so a newly added route cannot
// accidentally be exposed without authentication.
const SELF_AUTH_ROUTES: ReadonlySet<string> = new Set([
  "notify-urgent-announcement",
  "sync-team-members",
]);

export async function handleFetch(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  configureRuntime(env);

  let pathname: string;
  try {
    const url = new URL(req.url);
    pathname = url.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return jsonResponse({ error: "Bad request" }, 400);
  }

  if (pathname === "/health" || pathname === "/") {
    if (req.method === "OPTIONS") return optionsResponse();
    if (req.method !== "GET" && req.method !== "HEAD") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    return jsonResponse({ ok: true, service: "pada-api" });
  }

  const match = /^\/v1\/([^/]+)$/.exec(pathname);
  if (!match) return jsonResponse({ error: "Not found" }, 404);

  if (req.method === "OPTIONS") return optionsResponse();

  let name: string;
  try {
    name = decodeURIComponent(match[1]);
  } catch {
    return jsonResponse({ error: "Not found" }, 404);
  }
  // Own-property lookup only: prevents `__proto__`/`constructor`/`toString`
  // from resolving to Object.prototype members.
  const handler = Object.prototype.hasOwnProperty.call(ROUTES, name) ? ROUTES[name] : undefined;
  if (!handler) return jsonResponse({ error: "Not found" }, 404);

  if (!SELF_AUTH_ROUTES.has(name)) {
    if (!(await isApiKeyAuthorized(req))) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
  }

  try {
    return await handler(req, env, ctx);
  } catch (err) {
    console.error(`route ${name} error:`, err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}

export default {
  fetch: handleFetch,
  async scheduled(
    controller: ScheduledControllerLike,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    configureRuntime(env);
    await runScheduled(controller, env);
  },
};
