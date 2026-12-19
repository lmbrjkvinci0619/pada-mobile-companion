import { Observe } from "expo-observe";
import { renderHook } from "@testing-library/react-native";
import {
  logObserveEvent,
  observeAvailable,
  redactSensitiveText,
  reportObserveError,
  useMarkInteractive,
} from "./observability";

function lastCall<T>(mock: unknown): T {
  const calls = (mock as jest.Mock).mock.calls;
  return calls[calls.length - 1] as T;
}

describe("Observe configuration", () => {
  it("configures one Observe instance with the app's integrations", () => {
    expect(observeAvailable).toBe(true);
    expect(Observe.configure).toHaveBeenCalledTimes(1);
    expect(Observe.configure).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: expect.any(String),
        integrations: expect.objectContaining({
          "expo-router": {
            filteredParams: expect.arrayContaining([
              "token",
              "access_token",
              "refresh_token",
              "email",
              "password",
              "url",
            ]),
          },
          "expo-image": true,
          "react-native-reanimated": { reportWarnings: true },
        }),
      }),
    );
  });

  it("never uses an empty environment label", () => {
    const [config] = lastCall<[{ environment: string }]>(Observe.configure);
    expect(config.environment.trim()).not.toBe("");
  });
});

describe("logObserveEvent", () => {
  it("forwards the event name and options unchanged", () => {
    logObserveEvent("team.joined", { attributes: { source: "invite" } });

    expect(Observe.logEvent).toHaveBeenCalledWith("team.joined", {
      attributes: { source: "invite" },
    });
  });
});

describe("reportObserveError", () => {
  it("passes attributes through the reportError options", () => {
    const error = new Error("boom");

    reportObserveError(error, { "error.origin": "unit.test" });

    expect(Observe.reportError).toHaveBeenCalledWith(error, {
      attributes: { "error.origin": "unit.test" },
    });
  });

  it("omits the options object when there are no attributes", () => {
    const error = new Error("boom");

    reportObserveError(error);

    expect(Observe.reportError).toHaveBeenCalledWith(error, undefined);
  });

  it("redacts emails, bearer credentials, and secret parameters from the message and stack", () => {
    const error = new Error(
      "login failed for coach@example.com (Authorization: Bearer abc.def-123)",
    );
    error.stack =
      "Error: login failed for coach@example.com\n    at https://api.example.com/x?token=supersecret&ok=1";

    reportObserveError(error);

    const reported = lastCall<[Error]>(Observe.reportError)[0];
    expect(reported).not.toBe(error);
    expect(reported.message).toBe(
      "login failed for [redacted] (Authorization: Bearer [redacted])",
    );
    expect(reported.stack).toBe(
      "Error: login failed for [redacted]\n    at https://api.example.com/x?token=[redacted]&ok=1",
    );
    expect(reported.name).toBe("Error");
  });

  it("keeps the original error object when nothing needs redacting", () => {
    const error = new Error("HTTP 503");

    reportObserveError(error);

    const [reported] = lastCall<[Error]>(Observe.reportError);
    expect(reported).toBe(error);
  });

  it("redacts string attribute values", () => {
    reportObserveError(new Error("boom"), {
      "error.origin": "auth.login",
      "auth.email": "coach@example.com",
    });

    const [, options] = lastCall<[Error, { attributes: Record<string, string> }]>(
      Observe.reportError,
    );
    expect(options.attributes).toEqual({
      "error.origin": "auth.login",
      "auth.email": "[redacted]",
    });
  });
});

describe("redactSensitiveText", () => {
  it("leaves ordinary messages and module paths untouched", () => {
    const text = "TypeError at node_modules/@expo/router/build/x.js:12:3";

    expect(redactSensitiveText(text)).toBe(text);
  });
});

describe("useMarkInteractive", () => {
  it("marks interactive once the screen reports ready and does not repeat", async () => {
    const { rerender } = await renderHook(
      ({ ready }: { ready: boolean }) => useMarkInteractive(ready),
      { initialProps: { ready: false } },
    );

    expect(Observe.markInteractive).not.toHaveBeenCalled();

    await rerender({ ready: true });
    expect(Observe.markInteractive).toHaveBeenCalledTimes(1);

    await rerender({ ready: true });
    expect(Observe.markInteractive).toHaveBeenCalledTimes(1);
  });
});

describe("runtime without the native module (Expo Go)", () => {
  it("degrades to no-ops instead of throwing at import time", () => {
    jest.resetModules();
    jest.doMock("expo-observe", () => {
      throw new Error("Cannot find native module 'ExpoAppMetrics'");
    });

    const observability = require("./observability") as typeof import("./observability");

    expect(observability.observeAvailable).toBe(false);
    expect(() => observability.logObserveEvent("team.joined")).not.toThrow();
    expect(() => observability.reportObserveError(new Error("boom"))).not.toThrow();
    expect(() => observability.useMarkInteractive(true)).not.toThrow();
  });
});
