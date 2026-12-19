import * as Notifications from "expo-notifications";
import {
  addPushTokenRefreshListener,
  registerForPushNotificationsAsync,
  setupNotificationListeners,
} from "../notifications";

let mockIsRunningInExpoGo = false;

jest.mock("expo", () => ({
  isRunningInExpoGo: () => mockIsRunningInExpoGo,
}));

jest.mock("expo-notifications", () => ({
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
  clearLastNotificationResponseAsync: jest.fn().mockResolvedValue(undefined),
  addPushTokenListener: jest.fn(),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  PermissionStatus: { GRANTED: "granted", DENIED: "denied", UNDETERMINED: "undetermined" },
}));

type Listener = (arg: unknown) => void;

function makeNotification(identifier: string, data?: Record<string, unknown>) {
  return {
    request: {
      identifier,
      content: { data },
    },
  } as unknown as Notifications.Notification;
}

function responseFor(notification: Notifications.Notification) {
  return { notification } as unknown as Notifications.NotificationResponse;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("setupNotificationListeners", () => {
  const removeReceived = jest.fn();
  const removeResponse = jest.fn();
  let receivedListener: Listener;
  let responseListener: Listener;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsRunningInExpoGo = false;
    (Notifications.addNotificationReceivedListener as jest.Mock).mockImplementation(
      (listener: Listener) => {
        receivedListener = listener;
        return { remove: removeReceived };
      },
    );
    (Notifications.addNotificationResponseReceivedListener as jest.Mock).mockImplementation(
      (listener: Listener) => {
        responseListener = listener;
        return { remove: removeResponse };
      },
    );
    (Notifications.getLastNotificationResponseAsync as jest.Mock).mockResolvedValue(null);
  });

  it("routes a cold-start tap that launched the app from a killed state", async () => {
    const notification = makeNotification("cold-start-1", { announcementId: "ann-1" });
    (Notifications.getLastNotificationResponseAsync as jest.Mock).mockResolvedValue(
      responseFor(notification),
    );
    const onTap = jest.fn();

    setupNotificationListeners(undefined, onTap);
    await flush();

    expect(onTap).toHaveBeenCalledWith(notification, { announcementId: "ann-1" });
    expect(Notifications.clearLastNotificationResponseAsync).toHaveBeenCalledTimes(1);
  });

  it("does not replay the same response twice when both paths fire", async () => {
    const notification = makeNotification("cold-start-2", { announcementId: "ann-2" });
    (Notifications.getLastNotificationResponseAsync as jest.Mock).mockResolvedValue(
      responseFor(notification),
    );
    const onTap = jest.fn();

    setupNotificationListeners(undefined, onTap);
    await flush();
    responseListener(responseFor(notification));

    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("handles warm taps through the response listener", () => {
    const notification = makeNotification("warm-1", { announcementId: "ann-3" });
    const onTap = jest.fn();

    setupNotificationListeners(undefined, onTap);
    responseListener(responseFor(notification));

    expect(onTap).toHaveBeenCalledWith(notification, { announcementId: "ann-3" });
    expect(Notifications.clearLastNotificationResponseAsync).toHaveBeenCalledTimes(1);
  });

  it("does not navigate when there is no stored response", async () => {
    const onTap = jest.fn();

    setupNotificationListeners(undefined, onTap);
    await flush();

    expect(onTap).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponseAsync).not.toHaveBeenCalled();
  });

  it("forwards foreground notifications and removes both listeners", () => {
    const notification = makeNotification("received-1");
    const onReceived = jest.fn();

    const unsubscribe = setupNotificationListeners(onReceived);
    receivedListener(notification);
    unsubscribe();

    expect(onReceived).toHaveBeenCalledWith(notification);
    expect(removeReceived).toHaveBeenCalledTimes(1);
    expect(removeResponse).toHaveBeenCalledTimes(1);
  });
});

describe("remote push registration", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsRunningInExpoGo = false;
  });

  it("attaches the token refresh listener outside Expo Go", () => {
    const remove = jest.fn();
    (Notifications.addPushTokenListener as jest.Mock).mockReturnValue({ remove });

    const unsubscribe = addPushTokenRefreshListener("user-1");
    expect(Notifications.addPushTokenListener).toHaveBeenCalledTimes(1);
    unsubscribe();

    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("skips the token listener in Expo Go, where it throws on Android", () => {
    mockIsRunningInExpoGo = true;

    const unsubscribe = addPushTokenRefreshListener("user-1");
    expect(Notifications.addPushTokenListener).not.toHaveBeenCalled();
    expect(() => unsubscribe()).not.toThrow();
  });

  it("reports an unregistered state in Expo Go without requesting a push token", async () => {
    mockIsRunningInExpoGo = true;
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ status: "granted" });

    const state = await registerForPushNotificationsAsync("user-1");

    expect(state).toEqual({ permissionStatus: "granted", pushToken: null, isRegistered: false });
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });
});
