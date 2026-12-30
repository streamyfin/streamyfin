import { readFileSync } from "node:fs";
import { join } from "node:path";

const viewModel = readFileSync(
  join(__dirname, "../ios/NativePlayer/PlayerViewModel.swift"),
  "utf8",
);

/** A member's body, from its first line to the brace that closes it. */
const body = (start: string) =>
  viewModel.split(start, 2)[1]?.split("\n\t}", 1)[0] ?? "";

// A pause nobody asked for on the screen (headphones or a display unplugged, an
// interruption, Control Center) brought locked controls back, ready to use.
// PlayerViewModel imports UIKit and Expo, so its Swift only runs inside the app.
// Android: ControlsLockTest drives the view model itself.
describe("the iOS player's locked controls", () => {
  test("are hidden by the lock", () => {
    expect(body("func lockControls() {")).toMatch(
      /controlsLocked = true\s*controlsVisible = false/,
    );
  });

  test("stay hidden when playback pauses", () => {
    const pause = body(
      "func engine(_ engine: TransportEngine, didChangePause isPaused: Bool) {",
    );
    // Shown by hand here, the controls would get around the lock.
    expect(pause).toMatch(/if isPaused \{[^}]*\bshowControls\(\)/);
    expect(pause).not.toContain("controlsVisible = true");
    expect(body("func showControls() {")).toMatch(
      /^\s*guard !controlsLocked else \{ return \}\s*controlsVisible = true/,
    );
  });

  // Asked for before the lock is lifted, they would stay hidden.
  test("come back once unlocked", () => {
    expect(body("func unlockControls() {")).toMatch(
      /controlsLocked = false\s*showControls\(\)/,
    );
  });
});
