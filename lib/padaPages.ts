import { EXTERNAL_URLS } from "@/lib/urlUtils";

export interface PadaPage {
  slug: string;
  title: string;
  eyebrow: string;
  url: string;
  description: string;
}

/**
 * The pages of pada.org that matter to players. The TopScore API has no
 * articles/pages endpoint (`/api/articles` returns 404), so the app renders
 * these pages inside its own browser instead of pulling them from the API.
 *
 * Every URL below was verified against the live site.
 */
export const PADA_PAGES: PadaPage[] = [
  {
    slug: "about",
    title: "About PADA",
    eyebrow: "history",
    url: EXTERNAL_URLS.about,
    description: "History, mission, and core values of the Philadelphia Area Disc Alliance.",
  },
  {
    slug: "new-to-pada",
    title: "New to PADA?",
    eyebrow: "start here",
    url: EXTERNAL_URLS.newToPada,
    description: "Everything a first-time player needs to know before joining a league.",
  },
  {
    slug: "youth",
    title: "Youth",
    eyebrow: "youth",
    url: EXTERNAL_URLS.youth,
    description: "Youth leagues, clinics, and high school programs run by PADA.",
  },
  {
    slug: "rules",
    title: "Rules",
    eyebrow: "play",
    url: EXTERNAL_URLS.rules,
    description: "PADA rulebook, USAU rules, goaltimate rules, and the indoor ratio calculator.",
  },
  {
    slug: "resources",
    title: "Resources",
    eyebrow: "policies",
    url: EXTERNAL_URLS.resources,
    description: "Policies, financial assistance, captain resources, and documents.",
  },
  {
    slug: "fields",
    title: "Fields",
    eyebrow: "venues",
    url: EXTERNAL_URLS.fields,
    description: "Field locations, directions, and field details for PADA venues.",
  },
  {
    slug: "spirit-reporting",
    title: "Spirit Reporting",
    eyebrow: "spirit",
    url: EXTERNAL_URLS.spirit,
    description: "How to report spirit concerns and how reports are handled.",
  },
  {
    slug: "captains-packet",
    title: "Captains Packet",
    eyebrow: "captains",
    url: EXTERNAL_URLS.captainsPacket,
    description: "Guidance for team captains: registration, rosters, and game day.",
  },
  {
    slug: "posts",
    title: "PADA News",
    eyebrow: "news",
    url: EXTERNAL_URLS.posts,
    description: "The latest posts from PADA — announcements, updates, and stories.",
  },
  {
    slug: "pada-hall-of-fame",
    title: "Hall of Fame",
    eyebrow: "community",
    url: EXTERNAL_URLS.hallOfFame,
    description: "Honorees who have shaped the Philadelphia Ultimate community.",
  },
  {
    slug: "volunteering-for-pada",
    title: "Volunteering",
    eyebrow: "community",
    url: EXTERNAL_URLS.volunteer,
    description: "Ways to volunteer with PADA and help run local leagues.",
  },
  {
    slug: "scholarships",
    title: "Scholarships",
    eyebrow: "community",
    url: EXTERNAL_URLS.scholarships,
    description: "PADA scholarships for players and teams.",
  },
  {
    slug: "community",
    title: "Community",
    eyebrow: "community",
    url: EXTERNAL_URLS.community,
    description: "Community boards, forums, clubs, and other ways to connect.",
  },
  {
    slug: "financials",
    title: "Financials",
    eyebrow: "pada.org",
    url: EXTERNAL_URLS.financials,
    description: "PADA financial reports and yearly documents.",
  },
  {
    slug: "philly-leagues",
    title: "Philly Leagues",
    eyebrow: "leagues",
    url: EXTERNAL_URLS.phillyLeagues,
    description: "Current and upcoming leagues across the Philadelphia area.",
  },
  {
    slug: "satellite-leagues",
    title: "Satellite Leagues",
    eyebrow: "leagues",
    url: EXTERNAL_URLS.satelliteLeagues,
    description: "Leagues in surrounding areas run with PADA support.",
  },
  {
    slug: "pada-event-calendar",
    title: "Event Calendar",
    eyebrow: "schedule",
    url: EXTERNAL_URLS.schedule,
    description: "The full PADA event calendar for leagues, clinics, and tournaments.",
  },
];

export function findPadaPage(slug: string): PadaPage | undefined {
  return PADA_PAGES.find((page) => page.slug === slug);
}
