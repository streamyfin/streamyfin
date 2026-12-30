import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Expo's SceneGeometry, asked without a view, picks from every connected scene,
// the external display's included, and iOS may list that one first. Expo comes
// precompiled on iOS, so a patch to its source never reaches the app: the
// player's own code asks ApplicationScene instead.
const read = (file: string) => {
  const path = join(__dirname, "../ios", file);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** A member's body, from its first line to the brace that closes it. */
const body = (source: string, start: string, indent: string) =>
  source.split(start, 2)[1]?.split(`\n${indent}}`, 1)[0] ?? "";

test("the app's scene is one of its own, the one in front first", () => {
  const current = body(
    read("ExternalDisplay/ApplicationScene.swift"),
    "static func current() -> UIWindowScene? {",
    "\t",
  );
  expect(current).toContain(
    "let scenes = ExternalDisplayCoordinator.applicationWindowScenes()",
  );
  expect(current).toMatch(
    /\.foregroundActive \}\s*\?\? scenes\.first \{ \$0\.activationState == \.foregroundInactive \}\s*\?\? scenes\.first/,
  );
});

// It set the display's brightness and left the device's alone.
test("the brightness slider sets the screen of the app's scene", () => {
  expect(
    body(
      read("NativePlayer/SystemControlsController.swift"),
      "private static var screen: UIScreen? {",
      "\t",
    ),
  ).toContain("ApplicationScene.current()?.screen");
});

// With a display plugged in before playback, no view controller was found and
// the app fell back to the JS player.
test("the player presents from the app's window", () => {
  expect(
    body(
      read("NativePlayer/PresentedPlayer.swift"),
      "func resolvePlayerPresenter(",
      "",
    ),
  ).toContain("var top = ApplicationScene.keyWindow()?.rootViewController");
});
