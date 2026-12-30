import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// While the player uses an external display, Alert.alert could build its window
// with no scene, shown on neither screen: React Native's RCTKeyWindow() stops at
// the first foreground-active scene, and iOS often lists the display's first.
// React Native comes precompiled on iOS, so a patch to its source never reaches
// the app: AlertWindowScene wraps the alert's window getter at run time instead.
const read = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8") : "";
const fix = read(
  join(__dirname, "../ios/ExternalDisplay/AlertWindowScene.swift"),
);
const coordinator = read(
  join(__dirname, "../ios/ExternalDisplay/ExternalDisplayCoordinator.swift"),
);
const reactAlert = read(
  join(
    dirname(require.resolve("react-native/package.json")),
    "React/CoreModules/RCTAlertController.mm",
  ),
);

// A renamed getter would leave the wrapper nothing to wrap, with no error.
test("React Native still takes the alert window's scene from RCTKeyWindow()", () => {
  expect(reactAlert).toMatch(
    /- \(UIWindow \*\)alertWindow\s*\{\s*if \(_alertWindow == nil\) \{\s*UIWindowScene \*scene = RCTKeyWindow\(\)\.windowScene;/,
  );
});

test("wraps RCTAlertController's alertWindow around the original", () => {
  expect(fix).toContain('NSClassFromString("RCTAlertController")');
  expect(fix).toContain('NSSelectorFromString("alertWindow")');
  expect(fix).toMatch(/let window = original\(controller, selector\)/);
  expect(fix).toContain("method_setImplementation(");
});

test("gives the app's scene only to a window left without one", () => {
  expect(fix).toMatch(
    /if let window, window\.windowScene == nil, let scene = applicationScene\(\) \{\s*window\.windowScene = scene/,
  );
  expect(fix).toContain("ExternalDisplayCoordinator.applicationWindowScenes()");
});

test("installs the wrapper when the display's scene connects", () => {
  const willConnect =
    coordinator
      .split("willConnectTo session: UISceneSession", 2)[1]
      ?.split("func sceneDidDisconnect", 1)[0] ?? "";
  expect(willConnect).toContain("AlertWindowScene.installOnce()");
});
