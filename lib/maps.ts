import { Alert, Linking } from "react-native";
import type { Event, Location } from "@/types";

export function hasUsableCoordinates(loc?: Location | null): boolean {
  if (!loc) return false;
  return (
    loc.latitude != null &&
    loc.longitude != null &&
    Number.isFinite(loc.latitude) &&
    Number.isFinite(loc.longitude) &&
    (loc.latitude !== 0 || loc.longitude !== 0)
  );
}

export function hasAddressDetails(loc?: Location | null): boolean {
  if (!loc) return false;
  return !!(loc.address?.trim() || hasUsableCoordinates(loc));
}

function normalizeName(value?: string | null): string {
  return (value ?? "").toLowerCase().trim().replace(/\s+/g, " ");
}

function matchFieldByGame(game: Event, eventFields: Location[]): Location | undefined {
  if (eventFields.length === 0) return undefined;

  const gameLocId = game.location?.id;
  if (gameLocId && gameLocId !== "field") {
    const byId = eventFields.find((f) => f.id === gameLocId);
    if (byId && hasAddressDetails(byId)) return byId;
  }

  const targetName = normalizeName(game.fieldName ?? game.location?.name);
  if (!targetName) return undefined;

  const exact = eventFields.find((f) => normalizeName(f.name) === targetName);
  if (exact && hasAddressDetails(exact)) return exact;

  // Match complex prefixes like "Edgely 3" -> "Edgely" or "Edgely Fields"
  const prefixMatches = eventFields.filter((f) => {
    const fieldNorm = normalizeName(f.name);
    if (!fieldNorm) return false;
    return targetName.startsWith(fieldNorm) || fieldNorm.startsWith(targetName);
  });
  const bestPrefix = prefixMatches
    .filter((f) => hasAddressDetails(f))
    .sort((a, b) => (b.name?.length ?? 0) - (a.name?.length ?? 0))[0];
  if (bestPrefix) return bestPrefix;

  // Fallback: match on first significant word (e.g., "edgely" in "Edgely Field A")
  const firstWord = targetName.split(" ")[0];
  if (firstWord && firstWord.length >= 4) {
    const wordMatch = eventFields.find(
      (f) => hasAddressDetails(f) && normalizeName(f.name).includes(firstWord),
    );
    if (wordMatch) return wordMatch;
  }

  return undefined;
}

export function resolveGameLocation(
  game: Event,
  eventFields: Location[] = [],
  event?: Event,
): Location | undefined {
  const gameLoc = game.location;
  if (hasAddressDetails(gameLoc)) {
    return gameLoc;
  }

  const matchedField = matchFieldByGame(game, eventFields);
  if (matchedField) {
    return {
      ...matchedField,
      name: game.fieldName ?? matchedField.name ?? gameLoc?.name ?? "",
    };
  }

  if (hasAddressDetails(event?.location)) {
    return event?.location;
  }

  return gameLoc ?? event?.location;
}

export function formatLocationAddress(loc?: Location | null): string {
  if (!loc) return "";
  const seen = new Set<string>();
  const parts: string[] = [];

  for (const raw of [loc.address, loc.city, loc.state, loc.zip]) {
    const val = raw == null ? "" : String(raw).trim();
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(val);
  }

  return parts.join(", ");
}

export function buildGoogleMapsUrl(
  loc?: Location | null,
  fallbackQuery?: string | null,
): string | null {
  if (hasUsableCoordinates(loc)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${loc!.latitude},${loc!.longitude}`;
  }

  const formattedAddress = formatLocationAddress(loc);
  const query = formattedAddress || loc?.name?.trim() || fallbackQuery?.trim() || "";
  if (!query) return null;

  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(query)}`;
}

export function openGoogleMapsDirections(
  loc?: Location | null,
  fallbackQuery?: string | null,
): void {
  const url = buildGoogleMapsUrl(loc, fallbackQuery);
  if (!url) {
    Alert.alert("Address Unavailable", "No field address or coordinates are available for this game.");
    return;
  }
  Linking.openURL(url).catch(() => {
    Alert.alert("Error", "Unable to open Google Maps right now.");
  });
}
