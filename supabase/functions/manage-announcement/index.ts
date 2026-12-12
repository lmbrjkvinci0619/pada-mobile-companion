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

/** Runs work after the response is sent (Supabase EdgeRuntime). */
function runInBackground(work: Promise<unknown>): void {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(work);
    return;
  }
  void work.catch((err) => console.error("Background task failed:", err));
}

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
      } | Array<{
        id?: number | string;
        person_id?: number | string;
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

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Function is not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Authority is explicit: org-admin/coordinator in `app_roles`, team
    // authority in the `team_members` mirror. TopScore cannot supply roles.
    const { data: roleRow } = await supabase
      .from("app_roles")
      .select("is_org_admin, is_coordinator")
      .eq("topscore_person_id", personId)
      .maybeSingle();
    const isOrgAdmin = roleRow?.is_org_admin === true;
    const isCoordinator = roleRow?.is_coordinator === true;

    const { data: announcement, error: fetchError } = await supabase
      .from("announcements")
      .select("id, author_id, announcement_type, target_type, target_id, is_urgent, expires_at")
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
      // `/api/teams` carries no `captain_id` or `my_membership` (verified), so
      // the live API cannot prove team authority. Only the mirror can.
      const { data: membership } = await supabase
        .from("team_members")
        .select("role, teams!inner(topscore_id)")
        .eq("topscore_person_id", personId)
        .eq("teams.topscore_id", announcement.target_id)
        .maybeSingle();
      if (membership && TEAM_ADMIN_ROLES.has(normalizeTeamRole(membership.role))) {
        canManage = true;
      }
    }

    if (!canManage) {
      return new Response(JSON.stringify({ error: "Unauthorized to manage this announcement" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "delete") {
      // Emit the signal before deleting; the signal keeps its row because the
      // foreign key is ON DELETE SET NULL.
      await supabase.from("announcement_signals").insert({ announcement_id: announcementId, kind: "deleted" });
      const { error } = await supabase.from("announcements").delete().eq("id", announcementId);
      if (error) throw error;
    } else if (action === "expire") {
      const { error } = await supabase
        .from("announcements")
        .update({ expires_at: new Date().toISOString() })
        .eq("id", announcementId);
      if (error) throw error;
      await supabase.from("announcement_signals").insert({ announcement_id: announcementId, kind: "updated" });
    } else if (action === "toggle_urgent") {
      const becomesUrgent = isUrgent === true || isUrgent === "true";
      const { error } = await supabase
        .from("announcements")
        .update({ is_urgent: becomesUrgent })
        .eq("id", announcementId);
      if (error) throw error;
      await supabase.from("announcement_signals").insert({ announcement_id: announcementId, kind: "updated" });

      // Marking an existing post urgent is how a captain escalates a live
      // update. It must push just like an urgent post created that way.
      const isExpired = announcement.expires_at
        ? Date.parse(announcement.expires_at) <= Date.now()
        : false;
      if (becomesUrgent && announcement.is_urgent !== true && !isExpired) {
        const notifyWork = fetch(`${SUPABASE_URL}/functions/v1/notify-urgent-announcement`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          },
          body: JSON.stringify({ announcement_id: announcementId, topscoreToken }),
        })
          .then(async (res) => {
            if (!res.ok) {
              console.error("notify-urgent-announcement returned", res.status, await res.text());
            }
          })
          .catch((err) => console.error("Failed to invoke notify-urgent-announcement:", err));
        runInBackground(notifyWork);
      }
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
