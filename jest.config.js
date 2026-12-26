module.exports = {
  preset: 'jest-expo',
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/~/',
    '<rootDir>/.agents/',
    '<rootDir>/.codex/',
    '<rootDir>/.impeccable/',
    '<rootDir>/.kilo/',
    '<rootDir>/scratch/',
    '<rootDir>/e2e/',
    // Legacy Supabase Edge Function Deno tests (rollback reference only).
    '<rootDir>/supabase/',
    // Cloudflare Worker tests (run with `npm test` in workers/, see CI).
    '<rootDir>/workers/',
  ],
  modulePathIgnorePatterns: [
    '<rootDir>/~/',
    '<rootDir>/.agents/',
    '<rootDir>/.codex/',
    '<rootDir>/.impeccable/',
    '<rootDir>/.kilo/',
  ],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|nativewind|tailwindcss|react-native-reanimated|react-native-worklets-core|react-native-worklets)',
  ],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    '^expo$': '<rootDir>/__mocks__/expo.js',
    '^expo/src/winter$': '<rootDir>/__mocks__/expoWinter.js',
  },
  setupFiles: ['./jest.setup.js'],
};
