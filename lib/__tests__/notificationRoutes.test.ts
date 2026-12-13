import { routeFromNotificationData } from "../notificationRoutes";

describe("routeFromNotificationData", () => {
  it("routes an announcement id", () => {
    expect(routeFromNotificationData({ announcementId: "3b1f9c2e-1a44-4c3e-9d5f-2b7f3d8a1c00" })).toEqual({
      target: "announcement",
      href: "/announcements/3b1f9c2e-1a44-4c3e-9d5f-2b7f3d8a1c00",
    });
  });

  it("routes game and event ids", () => {
    expect(routeFromNotificationData({ gameId: "48211" })).toEqual({
      target: "game",
      href: "/games/48211",
    });
    expect(routeFromNotificationData({ eventId: "1290" })).toEqual({
      target: "event",
      href: "/events/1290",
    });
  });

  it("ignores non-string, empty, and oversized ids", () => {
    expect(routeFromNotificationData(undefined).target).toBe("none");
    expect(routeFromNotificationData({}).href).toBeNull();
    expect(routeFromNotificationData({ announcementId: 42 }).href).toBeNull();
    expect(routeFromNotificationData({ announcementId: "" }).href).toBeNull();
    expect(routeFromNotificationData({ announcementId: "a".repeat(65) }).href).toBeNull();
  });

  it("refuses ids that could escape the intended route", () => {
    expect(routeFromNotificationData({ announcementId: "../../settings/profile" }).href).toBeNull();
    expect(routeFromNotificationData({ gameId: "1/../../browse?url=https://evil.test" }).href).toBeNull();
    expect(routeFromNotificationData({ eventId: "1?x=2" }).href).toBeNull();
  });

  it("prefers announcement, then game, then event", () => {
    expect(
      routeFromNotificationData({ announcementId: "ann-1", gameId: "2", eventId: "3" }).target,
    ).toBe("announcement");
    expect(routeFromNotificationData({ gameId: "2", eventId: "3" }).target).toBe("game");
  });
});
