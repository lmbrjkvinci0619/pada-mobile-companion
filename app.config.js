const baseConfig = require("./app.json").expo;

const config = {
  expo: { ...baseConfig },
};

// The Android Maps key is injected at prebuild time from the environment
// (EAS env var or local .env) so it is never committed to the repository.
const googleMapsApiKey = process.env.GOOGLE_MAPS_API_KEY;
if (googleMapsApiKey) {
  config.expo.android = {
    ...config.expo.android,
    config: { googleMaps: { apiKey: googleMapsApiKey } },
  };
}

module.exports = config;
