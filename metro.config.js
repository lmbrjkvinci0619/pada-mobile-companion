const { getDefaultConfig } = require("expo/metro-config");
const { withNativewind } = require("nativewind/metro");

/**
 * react-native-css rewrites every bare `react-native` import to its own styled
 * component proxy, which only re-exports UI components. `expo-asset` reads
 * `AssetRegistry` from `react-native` at runtime, so it must keep resolving the
 * real module - otherwise `Asset.fromModule()` throws "Cannot read property
 * 'getAssetByID' of undefined" and `expo-font` can never load a font.
 */
const EXPO_ASSET_DIR = /[\\/]expo-asset[\\/]/;
const reactNativeEntry = require.resolve("react-native");

const config = getDefaultConfig(__dirname);
const nativewindConfig = withNativewind(config);
const resolveWithReactNativeCss = nativewindConfig.resolver.resolveRequest;

nativewindConfig.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    platform !== "web" &&
    moduleName === "react-native" &&
    EXPO_ASSET_DIR.test(context.originModulePath)
  ) {
    return { type: "sourceFile", filePath: reactNativeEntry };
  }
  return resolveWithReactNativeCss(context, moduleName, platform);
};

module.exports = nativewindConfig;
