// Shared CORS + JSON response helpers for the performance edge functions.

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extraHeaders },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: corsHeaders });
}

export function optionsResponse(): Response {
  return new Response("ok", { headers: corsHeaders });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Loose structural type for a service-role Supabase client inside helpers.
 * Keeping helper signatures on `any` avoids fighting the generated generic
 * client types without a generated `Database` schema in this repo.
 */
// deno-lint-ignore no-explicit-any
export type SupabaseLike = any;
