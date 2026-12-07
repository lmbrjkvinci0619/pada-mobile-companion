import { findPadaPage, PADA_PAGES } from "./padaPages";
import { EXTERNAL_URLS, getTopScoreUrl, normalizeTopScoreBaseUrl } from "./urlUtils";

describe("PADA page directory", () => {
  it("has unique slugs", () => {
    const slugs = PADA_PAGES.map((p) => p.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("only lists https pada.org URLs", () => {
    for (const page of PADA_PAGES) {
      expect(page.url.startsWith("https://pada.org/")).toBe(true);
    }
  });

  it("resolves a page by slug", () => {
    const page = findPadaPage("about");
    expect(page?.title).toBe("About PADA");
    expect(page?.url).toBe(EXTERNAL_URLS.about);
  });

  it("returns undefined for an unknown slug", () => {
    expect(findPadaPage("nope")).toBeUndefined();
  });
});

describe("external URLs", () => {
  it("points the about link at the history/mission page", () => {
    expect(EXTERNAL_URLS.about).toBe("https://pada.org/history-mission-core-values");
  });

  it("uses a working terms-of-service URL", () => {
    expect(EXTERNAL_URLS.terms).toBe("https://www.usetopscore.com/terms-of-service");
  });
});

describe("TopScore URL helpers", () => {
  it("normalizes a base URL with the /api suffix", () => {
    expect(normalizeTopScoreBaseUrl()).not.toMatch(/\/api\/?$/);
  });

  it("always prefixes paths with /api", () => {
    expect(getTopScoreUrl("/events?id=1")).toContain("/api/events?id=1");
  });
});
