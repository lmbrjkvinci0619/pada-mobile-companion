import type { TeamMember } from "@/types";

export type RosterGender = "women" | "men" | "other";

/**
 * TopScore reports gender as `female` / `male` (and occasionally
 * `woman_girl` / `man_boy` style identifiers). "female" contains "male" and
 * "woman" contains "man", so the female/woman checks have to run first.
 */
export function rosterGender(member: Pick<TeamMember, "gender">): RosterGender {
  const raw = (member.gender ?? "").toLowerCase().trim();
  if (!raw) return "other";
  // Word-boundary matches so "human", "Roman", "mankind" etc. don't count as men.
  if (/\b(female|woman|women|girl)/.test(raw)) return "women";
  if (/\b(male|man|men|boy)\b/.test(raw) && !/\bfemale/.test(raw)) return "men";
  return "other";
}

function capitalizeWord(word: string): string {
  if (!word) return "";
  const isUniformCase = word === word.toLowerCase() || word === word.toUpperCase();
  const base = isUniformCase ? word.toLowerCase() : word;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function formatPlayerName(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.split("-").map(capitalizeWord).join("-"))
    .join(" ");
}

export function memberDisplayName(member: TeamMember): string {
  const name = `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim();
  return name ? formatPlayerName(name) : "Player";
}
