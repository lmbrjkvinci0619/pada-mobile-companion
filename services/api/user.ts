import { apiClient } from "@/lib/apiClient";
import type { User } from "@/types";
import type { ApiPerson } from "@/types/api";
import { mapPerson } from "@/lib/mappers/topscore";

// ─── User / Profile ──────────────────────────────────────────────────────────
// The TopScore API exposes only /api/persons/me for the signed-in user.
// /api/persons/{id} returns 404, and there is no profile-update endpoint.
// Use searchPeople() or the roster endpoints to resolve other people.

export async function fetchCurrentUser(signal?: AbortSignal): Promise<User> {
  const rawData = await apiClient.getRaw<{ result?: ApiPerson | ApiPerson[]; status?: number }>("/api/persons/me", { signal });
  const result = rawData?.result;
  if (!result) {
    throw new Error("Invalid response from /api/persons/me: expected person object");
  }
  const person = Array.isArray(result) ? result[0] : result;
  if (!person || typeof person !== "object") {
    throw new Error("Invalid person data from /api/persons/me");
  }
  return mapPerson(person);
}