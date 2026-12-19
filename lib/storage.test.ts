import { storage } from "./storage";

describe("storage", () => {
  it("uses AsyncStorage when the native module is available", async () => {
    await storage.setItem("probe", "value");
    expect(await storage.getItem("probe")).toBe("value");

    await storage.removeItem("probe");
    expect(await storage.getItem("probe")).toBeNull();
  });

  it("falls back to memory instead of throwing when AsyncStorage cannot load", async () => {
    jest.resetModules();
    jest.doMock("@react-native-async-storage/async-storage", () => {
      throw new Error("[@RNC/AsyncStorage]: NativeModule: AsyncStorage is null.");
    });

    const fallback = require("./storage") as typeof import("./storage");

    expect(await fallback.storage.getItem("missing")).toBeNull();
    await fallback.storage.setItem("key", "value");
    expect(await fallback.storage.getItem("key")).toBe("value");
    await fallback.storage.removeItem("key");
    expect(await fallback.storage.getItem("key")).toBeNull();
  });
});
