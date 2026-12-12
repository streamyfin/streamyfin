import { readFileSync } from "node:fs";
import path from "node:path";

// Pins patches/expo-modules-core@58.0.30.patch. SceneGeometry answers lookups
// that start from no view (keyWindow(), windowScene()) from the connected
// scenes, and the native player adds one for an external display: on iOS 26
// and earlier whenever a display is plugged in, on iOS 27 while the player is
// up. That scene has no app window, so landing on it made keyWindow() nil, and
// expo-screen-orientation, which finds its root view controller there, could
// no longer lock the orientation. The patch keeps lookups on the app's own
// scenes. Drop it once Expo filters scene roles itself.
const source = readFileSync(
  path.join(
    path.dirname(require.resolve("expo-modules-core/package.json")),
    "ios/Utilities/SceneGeometry.swift",
  ),
  "utf8",
);

test("leaves the external display's scenes out of view-less lookups", () => {
  const windowScenes = source.slice(
    source.indexOf("private static func windowScenes()"),
  );
  expect(windowScenes).toMatch(
    /connectedScenes\s*\.compactMap \{ \$0 as\? UIWindowScene \}\s*\.filter \{ !isExternalDisplay\(\$0\) \}/,
  );
});

test("knows both names iOS gives the external display's role", () => {
  expect(source).toContain(
    '"UIWindowSceneSessionRoleExternalDisplayNonInteractive"',
  );
  expect(source).toContain('"UIWindowSceneSessionRoleExternalDisplay"');
});
