import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const TOPSCORE_BASE_URL = Deno.env.get("EXPO_PUBLIC_TOPSCORE_BASE_URL") ?? "https://pada.usetopscore.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const EXPO_TOKEN_PATTERN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_\-]+\]$/;

interface Payload {
  action?: "register" | "unregister" | "unregister_all";
  topscore_person_id?: string;
  topscore_token?: string;
  push_token?: string;
  device_id?: string;
  platform?: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({ error: "Function is not configured" }, 500);
    }

    const payload = (await req.json()) as Payload;
    const { action, topscore_person_id, topscore_token, push_token, device_id, platform } = payload;

    if (!action || !topscore_person_id || !topscore_token) {
      return jsonResponse({ error: "Missing action, topscore_person_id or topscore_token" }, 400);
    }
    if (!["register", "unregister", "unregister_all"].includes(action)) {
      return jsonResponse({ error: "Invalid action" }, 400);
    }
    if (action !== "unregister_all" && !push_token) {
      return jsonResponse({ error: "Missing push_token" }, 400);
    }
    if (push_token && !EXPO_TOKEN_PATTERN.test(push_token)) {
      return jsonResponse({ error: "Invalid push token format" }, 400);
    }
    if (device_id !== undefined && (typeof device_id !== "string" || device_id.length > 128)) {
      return jsonResponse({ error: "Invalid device_id" }, 400);
    }
    if (platform !== undefined && (typeof platform !== "string" || platform.length > 32)) {
      return jsonResponse({ error: "Invalid platform" }, 400);
    }
    if (typeof topscore_person_id !== "string" || topscore_person_id.length > 64) {
      return jsonResponse({ error: "Invalid topscore_person_id" }, 400);
    }

    // Verify the caller owns this TopScore identity before touching rows.
    const tsRes = await fetch(`${TOPSCORE_BASE_URL}/api/persons/me`, {
      headers: { Authorization: `Bearer ${topscore_token}` },
    });
    if (!tsRes.ok) {
      return jsonResponse({ error: "Invalid TopScore token" }, 401);
    }
    const tsData = await tsRes.json() as { result?: { id?: number | string; person_id?: number | string } | Array<{ id?: number | string; person_id?: number | string }> };
    const rawPerson = tsData.result;
    const person = (Array.isArray(rawPerson) ? rawPerson[0] : rawPerson) ?? undefined;
    // `/api/persons/me` returns the id in `id`; other payloads use `person_id`.
    const rawPersonId = person?.person_id ?? person?.id;
    if (rawPersonId === undefined || rawPersonId === null || rawPersonId === "") {
      return jsonResponse({ error: "Invalid TopScore response" }, 502);
    }
    if (String(rawPersonId) !== String(topscore_person_id)) {
      return jsonResponse({ error: "Token does not match topscore_person_id" }, 403);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    if (action === "register") {
      // A device token belongs to the person signed in on that device. Detach
      // it from any previous account first so a sign-out that never reached the
      // server cannot leak the new occupant's device to the old account.
      const { error: detachError } = await supabase
        .from("user_push_tokens")
        .delete()
        .eq("push_token", push_token)
        .neq("topscore_person_id", topscore_person_id);
      if (detachError) {
        console.warn("register push token detach failed:", detachError.message);
      }

      const { error } = await supabase
        .from("user_push_tokens")
        .upsert(
          {
            topscore_person_id,
            push_token,
            device_id: device_id ?? null,
            platform: platform ?? "expo",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "topscore_person_id,push_token" }
        );
      if (error) {
        console.error("register push token failed:", error.message);
        return jsonResponse({ error: "Failed to register token" }, 500);
      }
      return jsonResponse({ success: true });
    }

    if (action === "unregister") {
      const { error } = await supabase
        .from("user_push_tokens")
        .delete()
        .eq("topscore_person_id", topscore_person_id)
        .eq("push_token", push_token);
      if (error) {
        console.error("unregister push token failed:", error.message);
        return jsonResponse({ error: "Failed to unregister token" }, 500);
      }
      return jsonResponse({ success: true });
    }

    const { error } = await supabase
      .from("user_push_tokens")
      .delete()
      .eq("topscore_person_id", topscore_person_id);
    if (error) {
      console.error("unregister all push tokens failed:", error.message);
      return jsonResponse({ error: "Failed to unregister tokens" }, 500);
    }
    return jsonResponse({ success: true });
  } catch (err) {
    console.error("register-push-token error:", err);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
