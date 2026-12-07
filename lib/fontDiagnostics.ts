import { Platform } from "react-native";
import Constants from "expo-constants";
import { Asset } from "expo-asset";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Inter_400Regular } from "@expo-google-fonts/inter";
import { version as expoFontVersion } from "expo-font/package.json";
import { version as expoModulesCoreVersion } from "expo-modules-core/package.json";

const PROBE_TIMEOUT_MS = 8000;
const PROBE_FAMILY = "StartupFontProbe";
const TIMEOUT_PREFIX = "timed out:";

export type FontProbeStage = "native-module" | "asset-download" | "native-load";
export type FontProbeStatus = "ok" | "failed" | "timed-out" | "skipped";

export interface FontProbeStageResult {
  stage: FontProbeStage;
  status: FontProbeStatus;
  durationMs: number;
  detail?: string;
}

export interface FontProbeReport {
  stages: FontProbeStageResult[];
  healthy: boolean;
}

interface ExpoFontLoaderModule {
  loadAsync: (fontFamilyName: string, localUri: string) => Promise<void>;
}

function formatReactNativeVersion(): string {
  const constants = Platform.constants as unknown as {
    reactNativeVersion?: { major: number; minor: number; patch: number };
  };
  const version = constants.reactNativeVersion;
  return version ? `${version.major}.${version.minor}.${version.patch}` : "unknown";
}

function withTimeout<T>(promise: Promise<T>, stage: FontProbeStage): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${TIMEOUT_PREFIX} ${stage} after ${PROBE_TIMEOUT_MS}ms`)),
      PROBE_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function runStage(
  stage: FontProbeStage,
  run: () => Promise<string>,
): Promise<FontProbeStageResult> {
  const startedAt = Date.now();
  try {
    const detail = await withTimeout(run(), stage);
    return { stage, status: "ok", durationMs: Date.now() - startedAt, detail };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      stage,
      status: message.startsWith(TIMEOUT_PREFIX) ? "timed-out" : "failed",
      durationMs: Date.now() - startedAt,
      detail: message,
    };
  }
}

export async function probeFontLoading(): Promise<FontProbeReport> {
  const stages: FontProbeStageResult[] = [];
  const loader = requireOptionalNativeModule<ExpoFontLoaderModule>("ExpoFontLoader");

  stages.push({
    stage: "native-module",
    status: loader ? "ok" : "failed",
    durationMs: 0,
    detail: loader ? "ExpoFontLoader registered" : "ExpoFontLoader not registered",
  });

  if (!loader) return { stages, healthy: false };

  const download = await runStage("asset-download", async () => {
    const asset = Asset.fromModule(Inter_400Regular);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error("Asset.downloadAsync resolved without a localUri");
    return asset.localUri;
  });
  stages.push(download);

  if (download.status !== "ok" || !download.detail) return { stages, healthy: false };

  const localUri = download.detail;
  stages.push(
    await runStage("native-load", async () => {
      await loader.loadAsync(PROBE_FAMILY, localUri);
      return "ExpoFontLoader.loadAsync resolved";
    }),
  );

  return { stages, healthy: stages.every((stage) => stage.status === "ok") };
}

export function logFontEnvironment(): void {
  console.log("[FontDiag] environment", {
    platform: `${Platform.OS} ${String(Platform.Version)}`,
    reactNative: formatReactNativeVersion(),
    expo: Constants.expoConfig?.sdkVersion ?? "unknown",
    expoFontJs: expoFontVersion,
    expoModulesCoreJs: expoModulesCoreVersion,
  });
}

export function logFontProbeReport(report: FontProbeReport): void {
  for (const stage of report.stages) {
    const line = `[FontDiag] ${stage.stage}: ${stage.status} (${stage.durationMs}ms)${
      stage.detail ? ` - ${stage.detail}` : ""
    }`;
    if (stage.status === "failed" || stage.status === "timed-out") console.warn(line);
    else console.log(line);
  }

  if (report.healthy) {
    console.log("[FontDiag] native font loading is healthy");
    return;
  }

  const failed = report.stages.find(
    (stage) => stage.status === "failed" || stage.status === "timed-out",
  );

  if (failed?.stage === "native-module") {
    console.error(
      "[FontDiag] expo-font's native module is not registered in this build. The installed dev client does not match the JS bundle - rebuild the dev client.",
    );
  } else if (failed?.stage === "asset-download") {
    console.error(
      "[FontDiag] The font file never finished downloading. Metro could not serve the .ttf - check that the device can reach the Metro server on the LAN.",
    );
  } else if (failed?.stage === "native-load") {
    console.error(
      "[FontDiag] Native font registration never completed. The dev client's native expo-font build is out of sync with the JS packages - rebuild the dev client.",
    );
  }
}

export function runFontDiagnostics(): void {
  if (!__DEV__ || Platform.OS === "web") return;
  logFontEnvironment();
  probeFontLoading()
    .then(logFontProbeReport)
    .catch((e: unknown) => {
      console.error("[FontDiag] probe crashed:", e instanceof Error ? e.message : String(e));
    });
}
