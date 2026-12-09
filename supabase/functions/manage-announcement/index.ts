import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

// TopScore "Team Admin" roles. The API spells them with spaces
// ("assistant coach"), so normalize before comparing.
const TEAM_ADMIN_ROLES = new Set(["captain", "coach", "assistant_coach", "admin"]);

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

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { topscoreToken, announcementId, action, isUrgent } = await req.json();

    if (!topscoreToken || !announcementId || !action) {
      return new Response(JSON.stringify({ error: "Missing required fields" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (typeof announcementId !== "string" || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(announcementId)) {
      return new Response(JSON.stringify({ error: "Invalid announcementId" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (typeof action !== "string" || !["delete", "expire", "toggle_urgent"].includes(action)) {
      return new Response(JSON.stringify({ error: "Invalid action" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const tsRes = await fetch(`${TOPSCORE_BASE_URL}/api/persons/me`, {
      headers: { Authorization: `Bearer ${topscoreToken}` },
    });

    if (!tsRes.ok) {
      return new Response(JSON.stringify({ error: "Invalid TopScore token" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const tsData = await tsRes.json() as {
      result?: {
        id?: number | string;
        person_id?: number | string;
        role?: string;
        is_admin?: boolean;
        is_desktop_edit_enabled?: boolean;
        is_mobile_edit_enabled?: boolean;
        site_permission?: string;
        site_permissions?: string[];
        org_permissions?: string[];
      } | Array<{
        id?: number | string;
        person_id?: number | string;
        role?: string;
        is_admin?: boolean;
        is_desktop_edit_enabled?: boolean;
        is_mobile_edit_enabled?: boolean;
        site_permission?: string;
        site_permissions?: string[];
        org_permissions?: string[];
      }>;
    };
    const rawPerson = tsData.result;
    const person = (Array.isArray(rawPerson) ? rawPerson[0] : rawPerson) ?? undefined;
    // `/api/persons/me` returns the id in `id`; other payloads use `person_id`.
    const rawPersonId = person?.person_id ?? person?.id;
    if (rawPersonId === undefined || rawPersonId === null || rawPersonId === "") {
      return new Response(JSON.stringify({ error: "Invalid TopScore response" }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const personId = String(rawPersonId);
    const sitePermissions = [
      ...(Array.isArray(person?.site_permissions) ? person.site_permissions : []),
      ...(person?.site_permission ? [person.site_permission] : []),
    ];
    const orgPermissions = Array.isArray(person?.org_permissions) ? person.org_permissions : [];
    const isOrgAdmin =
      person?.is_admin === true ||
      sitePermissions.includes("admin") ||
      sitePermissions.includes("trusted_admin") ||
      sitePermissions.includes("lite_admin") ||
      orgPermissions.includes("admin") ||
      orgPermissions.includes("trusted_admin");
    // TopScore does not expose a coordinator permission through the API, but
    // it does expose whether the person may use the site's editing features.
    const canEditSite =
      person?.is_desktop_edit_enabled === true || person?.is_mobile_edit_enabled === true;
    const isCoordinator =
      sitePermissions.includes("coordinator") ||
      sitePermissions.includes("editor") ||
      canEditSite ||
      person?.role === "league_admin";

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Function is not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: announcement, error: fetchError } = await supabase
      .from("announcements")
      .select("id, author_id, announcement_type, target_type, target_id")
      .eq("id", announcementId)
      .single();

    if (fetchError || !announcement) {
      return new Response(JSON.stringify({ error: "Announcement not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let canManage =
      isOrgAdmin ||
      announcement.author_id === personId ||
      (isCoordinator && announcement.announcement_type !== "pada_org");

    if (!canManage && announcement.target_type === "team") {
      const teamsRes = await fetch(`${TOPSCORE_BASE_URL}/api/teams?person_id=${personId}&per_page=100`, {
        headers: { Authorization: `Bearer ${topscoreToken}` },
      });
      if (teamsRes.ok) {
        const teamsJson = await teamsRes.json() as {
          result?: Array<{ id?: number | string; captain_id?: number | string; my_membership?: { role?: string } }>;
        };
        const matched = (teamsJson.result ?? []).find((t) => String(t.id) === String(announcement.target_id));
        if (
          matched &&
          (String(matched.captain_id ?? "") === personId ||
            TEAM_ADMIN_ROLES.has(normalizeTeamRole(matched.my_membership?.role)))
        ) {
          canManage = true;
        }
      }
    }

    if (!canManage) {
      return new Response(JSON.stringify({ error: "Unauthorized to manage this announcement" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "delete") {
      const { error } = await supabase.from("announcements").delete().eq("id", announcementId);
      if (error) throw error;
    } else if (action === "expire") {
      const { error } = await supabase
        .from("announcements")
        .update({ expires_at: new Date().toISOString() })
        .eq("id", announcementId);
      if (error) throw error;
    } else if (action === "toggle_urgent") {
      const { error } = await supabase
        .from("announcements")
        .update({ is_urgent: Boolean(isUrgent) })
        .eq("id", announcementId);
      if (error) throw error;
    } else {
      return new Response(JSON.stringify({ error: "Unsupported action" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("manage-announcement error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
