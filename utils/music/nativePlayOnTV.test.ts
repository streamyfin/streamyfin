import { stubReactNative } from "@/test-utils/reactNative";

// TV builds leave this native module out (react-native.config.js), and loading
// it there fails as the app starts. The music provider imports this module on
// TV too, so it loads the package only off TV, like the provider does.
jest.mock(
  "react-native-track-player",
  () => {
    throw new Error("react-native-track-player is left out of TV builds");
  },
  { virtual: true },
);

test("on TV, Play leaves the player package unloaded", async () => {
  stubReactNative({ isTV: true });
  const { playNative }: typeof import("./nativePlay") = require("./nativePlay");

  await expect(playNative()).resolves.toBe("cancelled");
});
