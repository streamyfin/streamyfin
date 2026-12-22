import { readFileSync } from "node:fs";
import path from "node:path";
import {
  addExternalDisplayScene,
  EXTERNAL_DISPLAY_SCENE_CONFIGURATION,
  EXTERNAL_DISPLAY_SCENE_ROLE,
} from "./withExternalDisplayScene";

// expo/config-plugins pulls in the xcode package, which Jest cannot parse;
// only the pure helper is under test here, the mod runs at prebuild.
jest.mock("expo/config-plugins", () => ({
  WarningAggregator: { addWarningIOS: jest.fn() },
  withInfoPlist: (config: unknown) => config,
}));

// The scene manifest of Expo SDK 58's template, which runs the app on scenes.
const templatePlist = () => ({
  CFBundleName: "Streamyfin",
  UIApplicationSceneManifest: {
    UIApplicationSupportsMultipleScenes: false,
    UISceneConfigurations: {
      UIWindowSceneSessionRoleApplication: [
        {
          UISceneConfigurationName: "Default Configuration",
          UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
        },
      ],
    },
  },
});

test("adds the external display role next to the app's own scene", () => {
  const plist = addExternalDisplayScene(templatePlist());
  expect(plist.UIApplicationSceneManifest).toEqual({
    UIApplicationSupportsMultipleScenes: false,
    UISceneConfigurations: {
      UIWindowSceneSessionRoleApplication: [
        {
          UISceneConfigurationName: "Default Configuration",
          UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
        },
      ],
      UIWindowSceneSessionRoleExternalDisplayNonInteractive: [
        {
          UISceneConfigurationName: "External Display",
          UISceneDelegateClassName: "StreamyfinExternalDisplaySceneDelegate",
        },
      ],
    },
  });
  expect(plist.CFBundleName).toBe("Streamyfin");
});

test("writes the role once when prebuild runs again", () => {
  const twice = addExternalDisplayScene(
    addExternalDisplayScene(templatePlist()),
  );
  expect(twice).toEqual(addExternalDisplayScene(templatePlist()));
});

test("leaves an app without a scene manifest on its life cycle", () => {
  const plist = { CFBundleName: "Streamyfin" };
  expect(addExternalDisplayScene(plist)).toBe(plist);
});

// UIKit finds the delegate by the class name in the role; a rename on either
// side would leave the display mirrored on iOS 26 and earlier, with no error.
test("names the delegate and configuration the native module declares", () => {
  const swift = readFileSync(
    path.join(
      __dirname,
      "../modules/mpv-player/ios/ExternalDisplay/ExternalDisplayCoordinator.swift",
    ),
    "utf8",
  );
  expect(swift).toContain(
    `@objc(${EXTERNAL_DISPLAY_SCENE_CONFIGURATION.UISceneDelegateClassName})`,
  );
  expect(swift).toContain(
    `static let objcName = "${EXTERNAL_DISPLAY_SCENE_CONFIGURATION.UISceneDelegateClassName}"`,
  );
  expect(swift).toContain(
    `static let configurationName = "${EXTERNAL_DISPLAY_SCENE_CONFIGURATION.UISceneConfigurationName}"`,
  );
  expect(EXTERNAL_DISPLAY_SCENE_ROLE).toBe(
    "UIWindowSceneSessionRoleExternalDisplayNonInteractive",
  );
});
