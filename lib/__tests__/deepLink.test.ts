import { Linking } from "react-native";
import * as Notifications from "expo-notifications";
import {
  deepLinkFromNotificationData,
  parseDeepLinkUrl,
  resetColdStartDeepLinkForTests,
  resolveColdStartDeepLink,
  shouldSkipHomeBootstrap,
} from "@/lib/deepLink";

const getInitialURL = jest.spyOn(Linking, "getInitialURL");
const getLastResponse = Notifications.getLastNotificationResponseAsync as jest.Mock;

beforeEach(() => {
  resetColdStartDeepLinkForTests();
  getInitialURL.mockReset();
  getLastResponse.mockReset();
});

describe("parseDeepLinkUrl", () => {
  it("parses custom scheme, dev-client and universal links", () => {
    expect(parseDeepLinkUrl("padahub://games/123")).toEqual({
      target: "game",
      id: "123",
      href: "/games/123",
    });
    expect(parseDeepLinkUrl("exp://192.168.1.5:8081/--/events/abc-1?x=2")).toEqual({
      target: "event",
      id: "abc-1",
      href: "/events/abc-1",
    });
    expect(parseDeepLinkUrl("https://app.example.com/announcements/a_9")).toEqual({
      target: "announcement",
      id: "a_9",
      href: "/announcements/a_9",
    });
    expect(parseDeepLinkUrl("/teams/team-7")).toEqual({
      target: "team",
      id: "team-7",
      href: "/teams/team-7",
    });
  });

  it("ignores non-target routes and unsafe ids", () => {
    expect(parseDeepLinkUrl("padahub://")).toBeNull();
    expect(parseDeepLinkUrl("padahub://teams")).toBeNull();
    expect(parseDeepLinkUrl("https://app.example.com/settings/profile")).toBeNull();
    expect(parseDeepLinkUrl("padahub://games/..%2Fsettings")).toBeNull();
    expect(parseDeepLinkUrl(null)).toBeNull();
    expect(parseDeepLinkUrl("")).toBeNull();
  });
});

describe("deepLinkFromNotificationData", () => {
  it("maps validated notification data to targets", () => {
    expect(deepLinkFromNotificationData({ gameId: "g1" })).toEqual({
      target: "game",
      id: "g1",
      href: "/games/g1",
    });
    expect(deepLinkFromNotificationData({ eventId: "e1" })).toMatchObject({ target: "event" });
    expect(deepLinkFromNotificationData({ announcementId: "a1" })).toMatchObject({
      target: "announcement",
    });
    expect(deepLinkFromNotificationData({ gameId: "../settings" })).toBeNull();
    expect(deepLinkFromNotificationData({})).toBeNull();
    expect(deepLinkFromNotificationData(undefined)).toBeNull();
  });
});

describe("resolveColdStartDeepLink", () => {
  it("skips Home bootstrap only when a target exists", async () => {
    getInitialURL.mockResolvedValue(null);
    getLastResponse.mockResolvedValue(null);

    // Before detection settles, bootstrap waits.
    expect(shouldSkipHomeBootstrap({ ready: false, target: null })).toBe(true);

    await expect(resolveColdStartDeepLink()).resolves.toBeNull();
    expect(shouldSkipHomeBootstrap({ ready: true, target: null })).toBe(false);
  });

  it("prefers a notification launch target over the URL", async () => {
    getInitialURL.mockResolvedValue("padahub://events/e2");
    getLastResponse.mockResolvedValue({
      notification: { request: { content: { data: { gameId: "g1" } } } },
    });

    const target = await resolveColdStartDeepLink();
    expect(target).toEqual({ target: "game", id: "g1", href: "/games/g1" });
    expect(shouldSkipHomeBootstrap({ ready: true, target })).toBe(true);
  });

  it("falls back to the launch URL when there is no notification response", async () => {
    getInitialURL.mockResolvedValue("padahub://announcements/a1");
    getLastResponse.mockResolvedValue(null);

    const target = await resolveColdStartDeepLink();
    expect(target).toEqual({ target: "announcement", id: "a1", href: "/announcements/a1" });
  });

  it("resolves once and never throws when detection fails", async () => {
    getInitialURL.mockRejectedValue(new Error("no linking"));
    getLastResponse.mockRejectedValue(new Error("no notifications"));

    await expect(resolveColdStartDeepLink()).resolves.toBeNull();
    getInitialURL.mockRejectedValueOnce(new Error("should not be called again"));
    await expect(resolveColdStartDeepLink()).resolves.toBeNull();
    expect(getInitialURL).toHaveBeenCalledTimes(1);
  });
});
