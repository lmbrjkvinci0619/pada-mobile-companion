import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const VALID_TEAM_ROLES = new Set(["captain", "coach", "assistant_coach", "team_admin", "admin"]);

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
        person_id?: number | string;
        role?: string;
        is_admin?: boolean;
        site_permission?: string;
        site_permissions?: string[];
        org_permissions?: string[];
      } | Array<{
        person_id?: number | string;
        role?: string;
        is_admin?: boolean;
        site_permission?: string;
        site_permissions?: string[];
        org_permissions?: string[];
      }>;
    };
    const rawPerson = tsData.result;
    const person = (Array.isArray(rawPerson) ? rawPerson[0] : rawPerson) ?? undefined;
    if (!person?.person_id) {
      return new Response(JSON.stringify({ error: "Invalid TopScore response" }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const personId = String(person.person_id);
    const sitePermissions = [
      ...(Array.isArray(person.site_permissions) ? person.site_permissions : []),
      ...(person.site_permission ? [person.site_permission] : []),
    ];
    const orgPermissions = Array.isArray(person.org_permissions) ? person.org_permissions : [];
    const isOrgAdmin =
      person.is_admin === true ||
      sitePermissions.includes("admin") ||
      sitePermissions.includes("trusted_admin") ||
      sitePermissions.includes("lite_admin") ||
      orgPermissions.includes("admin") ||
      orgPermissions.includes("trusted_admin");
    const isCoordinator =
      sitePermissions.includes("coordinator") ||
      sitePermissions.includes("editor") ||
      person.role === "league_admin";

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
            VALID_TEAM_ROLES.has(matched.my_membership?.role ?? ""))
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
