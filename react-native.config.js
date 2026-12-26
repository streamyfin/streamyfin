// react-native.config.js
//https://docs.expo.dev/modules/autolinking/

const isTV = process.env?.EXPO_TV === "1";

// Expo module exclusions live in plugins/withTVAutolinking.ts.
module.exports = {
  dependencies: isTV
    ? {
        "react-native-pager-view": {
          platforms: { ios: null, android: null },
        },
        "react-native-track-player": {
          platforms: { ios: null, android: null },
        },
      }
    : {},
  project: {
    ios: {},
    android: {},
  },
};
