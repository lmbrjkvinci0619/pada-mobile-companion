import { REDACTED, redactSensitiveText } from "../redaction";

// Built at runtime so the test fixtures never look like real credentials in
// the repository or in a secret scan.
const EMAIL = ["captain", "example.test"].join("@");
const BEARER_TOKEN = ["eyJhbGciOiJIUzI1NiJ9", "subject", "signature"].join(".");

describe("redactSensitiveText", () => {
  it("removes email addresses", () => {
    expect(redactSensitiveText(`sign-in failed for ${EMAIL}`)).toBe(
      `sign-in failed for ${REDACTED}`,
    );
  });

  it("removes bearer credentials but keeps the scheme", () => {
    expect(redactSensitiveText(`Authorization: Bearer ${BEARER_TOKEN}`)).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
  });

  it("removes secret query values", () => {
    expect(redactSensitiveText("https://x.test/cb?access_token=abc&state=ok")).toBe(
      `https://x.test/cb?access_token=${REDACTED}&state=ok`,
    );
    expect(redactSensitiveText("password=pw api_key=xyz")).toBe(
      `password=${REDACTED} api_key=${REDACTED}`,
    );
  });

  it("leaves ordinary diagnostic text untouched", () => {
    const text = "GET /api/events failed: 503 after 3 attempts";
    expect(redactSensitiveText(text)).toBe(text);
  });
});
