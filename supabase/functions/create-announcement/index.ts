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

/**
 * Target ids are TopScore event/team ids or division names. Division names
 * legitimately contain spaces and apostrophes ("Women's", "Mixed 4v4"), so the
 * old `[A-Za-z0-9_-]` gate rejected real audiences with a generic failure.
 * Reject only the characters that would break a PostgREST filter expression or
 * inject into one.
 */
function isSafeTargetId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    !/["(),\\\r\n]/.test(value)
  );
}

/** Runs work after the response is sent (Supabase EdgeRuntime). */
function runInBackground(work: Promise<unknown>): void {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(work);
    return;
  }
  // Fallback for local development: fire-and-forget with a logged failure.
  void work.catch((err) => console.error("Background task failed:", err));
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
    if (trimmedTitle.length > 100 || trimmedContent.length > 2000) {
      return new Response(JSON.stringify({ error: "Title or content exceeds maximum length" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!isSafeTargetId(targetId)) {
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
      };
      status?: string | number;
    };
    const rawPerson = tsData.result as unknown;
    const person = (Array.isArray(rawPerson) ? rawPerson[0] : rawPerson) as
      | { id?: number | string; person_id?: number | string; first_name?: string; last_name?: string }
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

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Function is not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // TopScore exposes no role names, so org-admin/coordinator authority lives
    // in `app_roles` (service-role only). Team authority comes from the
    // `team_members` mirror. Both are re-checked here on every write.
    const { data: roleRow } = await supabase
      .from("app_roles")
      .select("is_org_admin, is_coordinator")
      .eq("topscore_person_id", personId)
      .maybeSingle();
    const isOrgAdmin = roleRow?.is_org_admin === true;
    const isCoordinator = roleRow?.is_coordinator === true;

    // PADA org announcements are always global and require org-admin authority.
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

    let canCreate = false;
    let authorRole: string = "member";

    if (isOrgAdmin || isCoordinator) {
      canCreate = true;
      authorRole = "league_admin";
    } else if (finalTargetType === "team") {
      const { data: memberData } = await supabase
        .from("team_members")
        .select("role, teams!inner(id, topscore_id)")
        .eq("topscore_person_id", personId)
        .eq("teams.topscore_id", finalTargetId)
        .maybeSingle();

      if (memberData && TEAM_ADMIN_ROLES.includes(normalizeTeamRole(memberData.role))) {
        canCreate = true;
        authorRole = "team_captain";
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
          // Never coerce: the string "false" is truthy, which would silently
          // turn a normal post into an urgent push.
          is_urgent: isUrgent === true || isUrgent === "true",
          expires_at: expiresAt || null,
        },
      ])
      .select()
      .single();

    if (insertResult.error) {
      throw insertResult.error;
    }

    const announcement = insertResult.data;

    // The audience index is what `list-announcements` queries. Adding it here
    // (atomically enough for a retry-safe caller) keeps reads O(indexed keys)
    // instead of growing a PostgREST `.or()` with every event a person played.
    const { error: audienceError } = await supabase.from("announcement_audiences").insert({
      announcement_id: announcement.id,
      audience_key: finalTargetId,
    });
    if (audienceError) {
      console.error("Failed to index announcement audience:", audienceError.message);
      await supabase.from("announcements").delete().eq("id", announcement.id);
      throw audienceError;
    }

    // Signal realtime subscribers to refetch. Signals carry no content, so a
    // subscriber outside the audience learns nothing.
    await supabase.from("announcement_signals").insert({
      announcement_id: announcement.id,
      kind: "created",
    });

    // Only urgent announcements push immediately (the composer says so and the
    // function is called notify-urgent-announcement). Non-urgent posts still
    // reach the in-app feed and the realtime signal.
    if (announcement.is_urgent === true) {
      const notifyWork = fetch(`${SUPABASE_URL}/functions/v1/notify-urgent-announcement`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        },
        body: JSON.stringify({ record: announcement, topscoreToken }),
      })
        .then(async (res) => {
          if (!res.ok) {
            console.error("notify-urgent-announcement returned", res.status, await res.text());
          }
        })
        .catch((err) => console.error("Failed to invoke notify-urgent-announcement:", err));
      // Recipient resolution can take longer than the HTTP timeout; keep the
      // caller responsive so the author does not retry and create duplicates.
      runInBackground(notifyWork);
    }

    return new Response(JSON.stringify(announcement), {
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
