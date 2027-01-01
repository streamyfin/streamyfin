module.exports = {
  preset: "jest-expo",
  clearMocks: true,
  globalSetup: "<rootDir>/test-utils/timeZone.ts",
  setupFiles: [
    "<rootDir>/test-utils/idleCallback.ts",
    "./node_modules/react-native-gesture-handler/jestSetup.js",
  ],
  setupFilesAfterEnv: ["<rootDir>/test-utils/unitSetup.ts"],
  // The native e2e backend clones and builds Seerr there, its own tests included.
  modulePathIgnorePatterns: ["/e2e/suites/syncplay/\\.tools/"],
  moduleNameMapper: {
    "^tsx/cjs$": "<rootDir>/test-utils/tsxRequireHook.ts",
    "^expo-file-system$": "<rootDir>/test-utils/fileSystemModule.ts",
    "^expo-linear-gradient$": "<rootDir>/test-utils/linearGradientModule.ts",
    "^expo-router$": "<rootDir>/test-utils/expoRouterModule.ts",
    "^@expo/vector-icons$": "<rootDir>/test-utils/vectorIconsModule.ts",
    "^react-native-mmkv$": "<rootDir>/test-utils/mmkvModule.ts",
    // Tests read the className a component was given: the engine would resolve
    // it, against a global.css that Jest never compiles.
    "^react-native-css/components$": "react-native",
    // What react-native's index loads for `Settings`.
    "/Libraries/Settings/Settings$": "<rootDir>/test-utils/nativeSettings.ts",
    "^react-i18next$": "<rootDir>/test-utils/i18nextModule.ts",
    "^@gorhom/bottom-sheet$": "<rootDir>/test-utils/bottomSheetModule.ts",
    "^@react-native-community/netinfo$":
      "<rootDir>/node_modules/@react-native-community/netinfo/jest/netinfo-mock.js",
    "^react-native-safe-area-context$":
      "<rootDir>/test-utils/safeAreaModule.ts",
  },
  transformIgnorePatterns: [
    "node_modules/(?!(.bun|(jest-)?react-native|@gorhom/bottom-sheet|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@sentry/.*|@jellyfin/sdk|@shopify/flash-list|native-base|react-native-svg|standard-navigation|jotai))",
  ],
  collectCoverageFrom: [
    "utils/**/*.{ts,tsx}",
    "hooks/**/*.{ts,tsx}",
    "providers/**/*.{ts,tsx}",
    "components/**/*.{ts,tsx}",
    "!**/*.test.{ts,tsx}",
    "!**/*.perf-test.{ts,tsx}",
    "!utils/jellyseerr/**",
  ],
};
