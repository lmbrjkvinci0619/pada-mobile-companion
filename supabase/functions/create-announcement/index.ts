import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// TopScore API configuration - must match the mobile app's EXPO_PUBLIC_TOPSCORE_BASE_URL
// Default: https://pada.usetopscore.com (without /api suffix - paths are appended)
const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const ANNOUNCEMENT_TARGET_TYPES: readonly string[] = ["league", "division", "team"];
const ANNOUNCEMENT_TYPES: readonly string[] = ["pada_org", "league_longterm", "game"];
// TopScore "Team Admin" roles. The API spells them with spaces
// ("assistant coach"), so compare normalized values only.
const TEAM_ADMIN_ROLES: readonly string[] = ["captain", "coach", "assistant_coach", "admin"];
const COORDINATOR_ROLES: readonly string[] = ["coordinator", "league_admin"];

/**
 * TopScore role strings arrive as "assistant coach" / "spirit captain" and
 * sometimes as legacy aliases ("team_captain"). Normalize before comparing.
 */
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

function normalizeRole(role: string): "league_admin" | "team_captain" {
  switch (normalizeTeamRole(role)) {
    case "league_admin":
    case "admin":
    case "lite_admin":
    case "trusted_admin":
    case "coordinator":
      return "league_admin";
    case "team_captain":
    case "captain":
    case "coach":
    case "assistant_coach":
    case "team_admin":
      return "team_captain";
    case "chaperone":
    case "volunteer":
    case "staff":
    case "player":
    default:
      return "team_captain";
  }
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ALLOWED_CONTENT_TAGS = new Set(["b", "i", "u", "em", "strong", "br", "p"]);

/**
 * Sanitizes announcement content server-side. The mobile app sanitizes too,
 * but this function is the actual trust boundary: it is reachable directly
 * with the anon key, so it cannot rely on the client having cleaned the
 * payload. Allowed tags are re-emitted without attributes, so event
 * handlers, styles, and URLs can never survive.
 */
function sanitizeContent(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (_match, rawName: string) => {
      const name = rawName.toLowerCase();
      if (!ALLOWED_CONTENT_TAGS.has(name)) return "";
      return _match.startsWith("</") ? `</${name}>` : `<${name}>`;
    })
    .replace(/javascript:/gi, "")
    .replace(/vbscript:/gi, "")
    .replace(/data:text\/html/gi, "")
    .trim();
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { topscoreToken, targetType, targetId, title, content, isUrgent, announcementType, expiresAt } = await req.json();

    if (!topscoreToken || !targetType || !targetId || !title || !content) {
      return new Response(JSON.stringify({ error: "Missing required fields" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const trimmedTitle = String(title).trim();
    const trimmedContent = sanitizeContent(content);
    if (trimmedTitle.length === 0 || trimmedContent.length === 0) {
      return new Response(JSON.stringify({ error: "Title and content must not be empty" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (trimmedTitle.length > 200 || trimmedContent.length > 5000) {
      return new Response(JSON.stringify({ error: "Title or content exceeds maximum length" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (typeof targetId !== "string" || targetId.length > 200 || !/^[A-Za-z0-9_\-:.]+$/.test(targetId)) {
      return new Response(JSON.stringify({ error: "Invalid target_id" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (expiresAt !== undefined && expiresAt !== null && Number.isNaN(Date.parse(expiresAt))) {
      return new Response(JSON.stringify({ error: "Invalid expiresAt timestamp" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const finalAnnouncementType = announcementType || "league_longterm";
    if (!ANNOUNCEMENT_TYPES.includes(finalAnnouncementType)) {
      return new Response(JSON.stringify({ error: `Invalid announcement_type. Must be one of: ${ANNOUNCEMENT_TYPES.join(", ")}` }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Validate target type
    if (!ANNOUNCEMENT_TARGET_TYPES.includes(targetType)) {
      return new Response(JSON.stringify({ error: `Invalid target_type. Must be one of: ${ANNOUNCEMENT_TARGET_TYPES.join(", ")}` }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 1. Verify TopScore token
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
        first_name?: string;
        last_name?: string;
        role?: string;
        is_admin?: boolean;
        is_desktop_edit_enabled?: boolean;
        is_mobile_edit_enabled?: boolean;
        site_permission?: string;
        site_permissions?: string[];
        org_permissions?: string[];
      };
      status?: string | number;
    };
    const rawPerson = tsData.result as unknown;
    const person = (Array.isArray(rawPerson) ? rawPerson[0] : rawPerson) as
      | { id?: number | string; person_id?: number | string; first_name?: string; last_name?: string; role?: string; is_admin?: boolean; is_desktop_edit_enabled?: boolean; is_mobile_edit_enabled?: boolean; site_permission?: string; site_permissions?: string[]; org_permissions?: string[] }
      | undefined;
    // `/api/persons/me` returns the id in `id`; other payloads use `person_id`.
    const rawPersonId = person?.person_id ?? person?.id;
    if (!person || rawPersonId === undefined || rawPersonId === null || rawPersonId === "") {
      return new Response(JSON.stringify({ error: "Invalid TopScore response" }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const personId = String(rawPersonId);
    const personName = `${person.first_name ?? ""} ${person.last_name ?? ""}`.trim();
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
    // TopScore does not expose a coordinator permission through the API, but
    // it does expose whether the person may use the site's editing features.
    const canEditSite =
      person.is_desktop_edit_enabled === true || person.is_mobile_edit_enabled === true;
    const isCoordinator =
      sitePermissions.includes("coordinator") ||
      canEditSite ||
      COORDINATOR_ROLES.includes(normalizeTeamRole(person.role));

    // PADA org announcements require org admin role and are always global
    let finalTargetType = targetType;
    let finalTargetId = targetId;
    if (finalAnnouncementType === "pada_org") {
      if (!isOrgAdmin) {
        return new Response(JSON.stringify({ error: "Only league admins can create PADA organization announcements" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      finalTargetType = "league";
      finalTargetId = "pada-global";
    }
    
    // 2. Check permissions based on hierarchy
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Function is not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    let canCreate = false;
    let authorRole: string = "member";

    if (isOrgAdmin || isCoordinator) {
      canCreate = true;
      authorRole = "league_admin";
    } else if (finalTargetType === "team") {
      // Check if user is a captain of this team in Supabase or TopScore
      const { data: memberData } = await supabase
        .from("team_members")
        .select("role, teams!inner(id, topscore_id)")
        .eq("topscore_person_id", personId)
        .eq("teams.topscore_id", finalTargetId)
        .single();

      if (memberData && TEAM_ADMIN_ROLES.includes(normalizeTeamRole(memberData.role))) {
        canCreate = true;
        authorRole = normalizeRole(memberData.role);
      } else {
        const teamsRes = await fetch(`${TOPSCORE_BASE_URL}/api/teams?person_id=${personId}&per_page=100`, {
          headers: { Authorization: `Bearer ${topscoreToken}` },
        });
        if (teamsRes.ok) {
          const teamsJson = await teamsRes.json() as {
            result?: Array<{
              id?: number | string;
              captain_id?: number | string;
              my_membership?: { role?: string };
            }>;
          };
          const matchedTeam = (teamsJson.result ?? []).find((t) => String(t.id) === String(finalTargetId));
          if (
            matchedTeam &&
            (String(matchedTeam.captain_id ?? "") === personId ||
              TEAM_ADMIN_ROLES.includes(normalizeTeamRole(matchedTeam.my_membership?.role)))
          ) {
            canCreate = true;
            authorRole = "team_captain";
          }
        }
      }
    }

    if (!canCreate) {
      return new Response(JSON.stringify({ error: "Unauthorized to create this announcement" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 3. Insert announcement with proper pagination handling
    const insertResult = await supabase
      .from("announcements")
      .insert([
        {
          author_id: personId,
          author_name: personName,
          author_role: authorRole,
          announcement_type: finalAnnouncementType,
          target_type: finalTargetType,
          target_id: finalTargetId,
          title: trimmedTitle,
          content: trimmedContent,
          is_urgent: isUrgent || false,
          expires_at: expiresAt || null,
        },
      ])
      .select()
      .single();

    if (insertResult.error) {
      throw insertResult.error;
    }

    // Fire the push-notification pipeline for the new announcement.
    // Authenticated with the service role key; never blocks the response on failure.
    try {
      const notifyRes = await fetch(`${SUPABASE_URL}/functions/v1/notify-urgent-announcement`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
        body: JSON.stringify({ record: insertResult.data, topscoreToken }),
      });
      if (!notifyRes.ok) {
        console.error("notify-urgent-announcement returned", notifyRes.status, await notifyRes.text());
      }
    } catch (notifyErr) {
      console.error("Failed to invoke notify-urgent-announcement:", notifyErr);
    }

    return new Response(JSON.stringify(insertResult.data), {
      status: 201,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err) {
    console.error("create-announcement error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
