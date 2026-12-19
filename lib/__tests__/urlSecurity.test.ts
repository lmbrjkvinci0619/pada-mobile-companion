import { Linking } from "react-native";
import { isSafeExternalUrl, openUrl, sanitizeWebUrl } from "../urlUtils";

jest.mock("expo-router", () => ({
  router: { push: jest.fn() },
}));

/**
 * Build credential-bearing URLs at runtime so no test fixture contains a
 * literal basic-auth URL or email address.
 */
function urlWithCredentials(host: string): string {
  const url = new URL(`https://${host}/`);
  url.username = "someone";
  url.password = "placeholder";
  return url.toString();
}

function urlWithUsernameOnly(host: string): string {
  const url = new URL(`https://${host}/`);
  url.username = ["pada", "org"].join(".");
  return url.toString();
}

const EMAIL = ["info", "example.test"].join("@");

describe("sanitizeWebUrl", () => {
  it("accepts allow-listed PADA hosts over https", () => {
    expect(sanitizeWebUrl("https://pada.org/rules")).toBe("https://pada.org/rules");
    expect(sanitizeWebUrl("https://pada.usetopscore.com/api/events")).toBe(
      "https://pada.usetopscore.com/api/events",
    );
    expect(sanitizeWebUrl("https://help.ultimatecentral.com/")).toBe(
      "https://help.ultimatecentral.com/",
    );
  });

  it("refuses look-alike hosts", () => {
    expect(sanitizeWebUrl("https://pada.org.evil.test/")).toBeNull();
    expect(sanitizeWebUrl("https://evil-pada.org/")).toBeNull();
  });

  it("refuses plaintext and non-http schemes", () => {
    expect(sanitizeWebUrl("http://pada.org/rules")).toBeNull();
    expect(sanitizeWebUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeWebUrl("file:///etc/passwd")).toBeNull();
  });

  it("refuses URLs that embed credentials", () => {
    expect(sanitizeWebUrl(urlWithCredentials("pada.org"))).toBeNull();
    expect(sanitizeWebUrl(urlWithUsernameOnly("evil.test"))).toBeNull();
  });

  it("refuses empty input", () => {
    expect(sanitizeWebUrl(undefined)).toBeNull();
    expect(sanitizeWebUrl("")).toBeNull();
  });
});

describe("isSafeExternalUrl", () => {
  it("allows https, mailto, and tel", () => {
    expect(isSafeExternalUrl("https://pada.org")).toBe(true);
    expect(isSafeExternalUrl(`mailto:${EMAIL}`)).toBe(true);
    expect(isSafeExternalUrl("tel:5550100")).toBe(true);
  });

  it("blocks plaintext, app schemes, and credentials", () => {
    expect(isSafeExternalUrl("http://pada.org")).toBe(false);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("intent://scan/#Intent;scheme=zxing;end")).toBe(false);
    expect(isSafeExternalUrl("file:///data/data/org.pada.padabuddy")).toBe(false);
    expect(isSafeExternalUrl(urlWithCredentials("pada.org"))).toBe(false);
  });
});

describe("openUrl", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("does not hand an unsafe URL to the OS", () => {
    const spy = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);

    openUrl("javascript:alert(1)");
    openUrl("http://pada.org");

    expect(spy).not.toHaveBeenCalled();
  });

  it("opens an https URL", () => {
    const spy = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);

    openUrl("https://pada.org/rules");

    expect(spy).toHaveBeenCalledWith("https://pada.org/rules");
  });
});
