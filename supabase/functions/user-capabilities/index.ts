import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Server-derived capabilities for the signed-in person.
//
// TopScore exposes no role/permission names through its API: `/api/persons/me`
// carries no `role`, `is_admin`, `site_permissions`, or `org_permissions`
// (verified 2026-12-09). The only capability signal is the pair
// `is_desktop_edit_enabled` / `is_mobile_edit_enabled`, which says "may edit
// site content" - not "runs leagues".
//
// Org-admin and coordinator authority lives in the `app_roles` table. Rows
// self-seed at login via `sync-my-roles` (source = 'api-seed'); operator
// grants use source = 'manual'. Team roles come from the Supabase
// `team_members` mirror, which the caller's `sync-my-roles` seeds with their
// own rows at login. The client uses this response only for UX; every write
// re-checks authority server-side.

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizeTeamRole(raw: unknown): string {
  const token = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  switch (token) {
    case "":
      return "";
    case "team_admin":
    case "administrator":
      return "admin";
    case "team_captain":
      return "captain";
    case "asst_coach":
      return "assistant_coach";
    default:
      return token;
  }
}

async function resolvePerson(token: string): Promise<{
  personId: string;
  canEditSite: boolean;
} | null> {
  try {
    const res = await fetch(`${TOPSCORE_BASE_URL}/api/persons/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json() as {
      result?: {
        id?: number | string;
        person_id?: number | string;
        is_desktop_edit_enabled?: boolean;
        is_mobile_edit_enabled?: boolean;
      } | Array<{
        id?: number | string;
        person_id?: number | string;
        is_desktop_edit_enabled?: boolean;
        is_mobile_edit_enabled?: boolean;
      }>;
    };
    const raw = Array.isArray(data.result) ? data.result[0] : data.result;
    const id = raw?.person_id ?? raw?.id;
    if (id === undefined || id === null || id === "") return null;
    return {
      personId: String(id),
      canEditSite:
        raw?.is_desktop_edit_enabled === true || raw?.is_mobile_edit_enabled === true,
    };
  } catch {
    return null;
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const token = typeof body.topscoreToken === "string" ? body.topscoreToken : "";
    if (!token) return jsonResponse({ error: "Missing topscoreToken" }, 400);

    const person = await resolvePerson(token);
    if (!person) return jsonResponse({ error: "Invalid TopScore token" }, 401);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: roleRow } = await supabase
      .from("app_roles")
      .select("is_org_admin, is_coordinator")
      .eq("topscore_person_id", person.personId)
      .maybeSingle();

    const result: {
      is_org_admin: boolean;
      is_coordinator: boolean;
      can_edit_site: boolean;
      team_roles: Record<string, string>;
    } = {
      is_org_admin: roleRow?.is_org_admin === true,
      is_coordinator: roleRow?.is_coordinator === true,
      can_edit_site: person.canEditSite,
      team_roles: {},
    };

    if (body.includeTeamRoles === true) {
      const { data: memberships } = await supabase
        .from("team_members")
        .select("role, teams!inner(topscore_id)")
        .eq("topscore_person_id", person.personId);

      for (const row of memberships ?? []) {
        const related = (row as { teams?: unknown }).teams;
        const team = Array.isArray(related) ? related[0] : related;
        const topscoreId = (team as { topscore_id?: unknown } | null | undefined)?.topscore_id;
        const role = normalizeTeamRole((row as { role?: unknown }).role);
        if (typeof topscoreId === "string" && topscoreId.length > 0 && role) {
          result.team_roles[topscoreId] = role;
        }
      }
    }

    return jsonResponse(result);
  } catch (err) {
    console.error("user-capabilities error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
