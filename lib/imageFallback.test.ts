import { imageFallbackUrls } from "./imageFallback";

const BASE = "https://d36m266ykvepgv.cloudfront.net/uploads/media/abc123";

describe("imageFallbackUrls", () => {
  it("returns the uri first, then the other size variants", () => {
    expect(imageFallbackUrls(`${BASE}/s-370-370/logo.png`)).toEqual([
      `${BASE}/s-370-370/logo.png`,
      `${BASE}/s-280-280/logo.png`,
      `${BASE}/s-200-200/logo.png`,
      `${BASE}/s-40-40/logo.png`,
    ]);
  });

  it("reorders when the preferred size is not 370", () => {
    expect(imageFallbackUrls(`${BASE}/s-200-200/logo.png`)).toEqual([
      `${BASE}/s-200-200/logo.png`,
      `${BASE}/s-370-370/logo.png`,
      `${BASE}/s-280-280/logo.png`,
      `${BASE}/s-40-40/logo.png`,
    ]);
  });

  it("passes through URLs that do not match the size-variant pattern", () => {
    expect(imageFallbackUrls("https://example.com/logo.png")).toEqual(["https://example.com/logo.png"]);
    expect(imageFallbackUrls(`${BASE}/edgely-7-1-6.jpg`)).toEqual([`${BASE}/edgely-7-1-6.jpg`]);
  });

  it("handles empty input", () => {
    expect(imageFallbackUrls(undefined)).toEqual([]);
    expect(imageFallbackUrls("")).toEqual([]);
  });
});
