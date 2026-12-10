import {
  checkLoginRateLimit,
  recordFailedLogin,
  clearLoginRateLimit,
  getLoginAttemptsRemaining,
  isValidEmail,
  sanitizeAnnouncementContent,
  htmlToPlainText,
} from "../validation";

describe("login rate limiting", () => {
  const identifier = "rate-limit-test@example.com";

  beforeEach(() => {
    clearLoginRateLimit(identifier);
  });

  it("does not lock the account out after two failed attempts", () => {
    recordFailedLogin(identifier);
    recordFailedLogin(identifier);

    expect(checkLoginRateLimit(identifier).allowed).toBe(true);
    expect(getLoginAttemptsRemaining(identifier)).toBe(3);
  });

  it("locks the account out once the attempt budget is exhausted", () => {
    for (let i = 0; i < 5; i++) {
      recordFailedLogin(identifier);
    }

    const result = checkLoginRateLimit(identifier);
    expect(result.allowed).toBe(false);
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  it("resets the counter when the limit is cleared", () => {
    for (let i = 0; i < 5; i++) {
      recordFailedLogin(identifier);
    }
    clearLoginRateLimit(identifier);

    expect(checkLoginRateLimit(identifier).allowed).toBe(true);
    expect(getLoginAttemptsRemaining(identifier)).toBe(5);
  });

  it("tracks identifiers independently", () => {
    recordFailedLogin(identifier);
    recordFailedLogin("someone-else@example.com");

    expect(getLoginAttemptsRemaining(identifier)).toBe(4);
    expect(getLoginAttemptsRemaining("someone-else@example.com")).toBe(4);
  });
});

describe("isValidEmail", () => {
  it("accepts a trimmed, well-formed address", () => {
    expect(isValidEmail("  user@example.com ")).toBe(true);
  });

  it("rejects malformed addresses", () => {
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail("user@")).toBe(false);
  });
});

describe("sanitizeAnnouncementContent", () => {
  it("strips script tags and inline event handlers", () => {
    const dirty = '<script>alert(1)</script><p onclick="steal()">hi</p>';
    const clean = sanitizeAnnouncementContent(dirty);

    expect(clean).not.toContain("script");
    expect(clean).not.toContain("onclick");
    expect(clean).toContain("hi");
  });

  it("keeps a small allow-list of formatting tags", () => {
    expect(sanitizeAnnouncementContent("<b>bold</b>")).toBe("<b>bold</b>");
    expect(sanitizeAnnouncementContent("<iframe src='x'></iframe>")).toBe("");
  });
});

describe("htmlToPlainText", () => {
  it("removes markup instead of rendering tags literally", () => {
    expect(htmlToPlainText("<p>Hello <b>team</b></p>")).toBe("Hello team");
  });

  it("converts line breaks and entities to readable text", () => {
    expect(htmlToPlainText("First<br>Second &amp; third")).toBe("First\nSecond & third");
  });

  it("returns an empty string for non-string input", () => {
    expect(htmlToPlainText(null)).toBe("");
  });
});
