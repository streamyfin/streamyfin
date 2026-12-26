// react-native.config.js
//https://docs.expo.dev/modules/autolinking/

const isTV = process.env?.EXPO_TV === "1";

const disableForTV = (_moduleName) =>
  isTV
    ? {
        platforms: {
          ios: null,
          android: null,
        },
      }
    : undefined;

// Expo module exclusions live in plugins/withTVAutolinking.ts.
const dependencies = {
  "react-native-pager-view": disableForTV("react-native-pager-view"),
  "react-native-track-player": disableForTV("react-native-track-player"),
};

// Filter out undefined values
const cleanDependencies = Object.fromEntries(
  Object.entries(dependencies).filter(([_, value]) => value !== undefined),
);

module.exports = {
  dependencies: cleanDependencies,
  project: {
    ios: {},
    android: {},
  },
};
