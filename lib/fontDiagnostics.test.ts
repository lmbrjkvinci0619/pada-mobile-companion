jest.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: jest.fn(),
}));

jest.mock("expo-asset", () => ({
  Asset: { fromModule: jest.fn() },
}));

jest.mock("@expo-google-fonts/inter", () => ({
  Inter_400Regular: 1,
}));

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { sdkVersion: "58.0.0" } },
}));

import { requireOptionalNativeModule } from "expo-modules-core";
import { Asset } from "expo-asset";
import { probeFontLoading } from "./fontDiagnostics";

const mockRequireOptionalNativeModule = requireOptionalNativeModule as unknown as jest.Mock;
const mockFromModule = Asset.fromModule as unknown as jest.Mock;

function mockDownloadingAsset(localUri: string | null, download: () => Promise<void>) {
  mockFromModule.mockReturnValue({ downloadAsync: download, localUri });
}

describe("probeFontLoading", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it("reports a healthy chain when every stage succeeds", async () => {
    const loadAsync = jest.fn().mockResolvedValue(undefined);
    mockRequireOptionalNativeModule.mockReturnValue({ loadAsync });
    mockDownloadingAsset("file:///inter.ttf", () => Promise.resolve());

    const report = await probeFontLoading();

    expect(report.healthy).toBe(true);
    expect(report.stages.map((stage) => stage.stage)).toEqual([
      "native-module",
      "asset-download",
      "native-load",
    ]);
    expect(report.stages.every((stage) => stage.status === "ok")).toBe(true);
    expect(loadAsync).toHaveBeenCalledWith("StartupFontProbe", "file:///inter.ttf");
  });

  it("stops after the native module stage when ExpoFontLoader is missing", async () => {
    mockRequireOptionalNativeModule.mockReturnValue(null);

    const report = await probeFontLoading();

    expect(report.healthy).toBe(false);
    expect(report.stages).toHaveLength(1);
    expect(report.stages[0]).toMatchObject({ stage: "native-module", status: "failed" });
    expect(mockFromModule).not.toHaveBeenCalled();
  });

  it("reports a failed asset download without touching the native loader", async () => {
    const loadAsync = jest.fn();
    mockRequireOptionalNativeModule.mockReturnValue({ loadAsync });
    mockDownloadingAsset(null, () => Promise.reject(new Error("network down")));

    const report = await probeFontLoading();

    expect(report.healthy).toBe(false);
    expect(report.stages[1]).toMatchObject({ stage: "asset-download", status: "failed", detail: "network down" });
    expect(report.stages).toHaveLength(2);
    expect(loadAsync).not.toHaveBeenCalled();
  });

  it("times out a stalled asset download instead of hanging forever", async () => {
    jest.useFakeTimers();
    mockRequireOptionalNativeModule.mockReturnValue({ loadAsync: jest.fn() });
    mockDownloadingAsset(null, () => new Promise<void>(() => {}));

    const pending = probeFontLoading();
    await jest.advanceTimersByTimeAsync(8000);
    const report = await pending;

    expect(report.healthy).toBe(false);
    expect(report.stages[1]).toMatchObject({ stage: "asset-download", status: "timed-out" });
  });

  it("reports a failed native load with the underlying error", async () => {
    const loadAsync = jest.fn().mockRejectedValue(new Error("typeface rejected"));
    mockRequireOptionalNativeModule.mockReturnValue({ loadAsync });
    mockDownloadingAsset("file:///inter.ttf", () => Promise.resolve());

    const report = await probeFontLoading();

    expect(report.healthy).toBe(false);
    expect(report.stages[2]).toMatchObject({
      stage: "native-load",
      status: "failed",
      detail: "typeface rejected",
    });
  });
});
