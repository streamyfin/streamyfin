import { readFileSync } from "node:fs";
import { join } from "node:path";

// Setting the volume parks an MPVolumeView in a window found from no view.
// While the player shows the video on an external display, that display has a
// scene of its own, active, and iOS may list it first: the view then landed in
// the display's window instead of the app's.
const source = readFileSync(
  join(__dirname, "ios/SystemVolumeModule.swift"),
  "utf8",
);
const foregroundWindow =
  source
    .split("private static func foregroundWindow()", 2)[1]
    ?.split("\n  }\n", 1)[0] ?? "";

test("looks for the window among the app's own scenes only", () => {
  expect(foregroundWindow).toMatch(
    /connectedScenes\s*\.compactMap \{ \$0 as\? UIWindowScene \}\s*\.filter \{ \$0\.session\.role == \.windowApplication \}/,
  );
});
