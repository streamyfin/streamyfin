import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (file: string) =>
  readFileSync(join(__dirname, "../ios", file), "utf8");
const screen = read("NativePlayer/NativePlayerViewController.swift");
const coordinator = read("ExternalDisplay/ExternalDisplayCoordinator.swift");

/** A member's body, from its first line to the brace that closes it. */
const body = (source: string, start: string) =>
  source.split(start, 2)[1]?.split("\n\t}", 1)[0] ?? "";

// The picture in picture button closes the player's screen, which lets the
// external display go, and the return presents the same screen again. Claimed
// only when the view loaded, the display was gone for the rest of the playback:
// plugged in after a trip through picture in picture, it mirrored the app. When
// the video goes to the display is tests/native/ExternalDisplayPolicyTests.swift;
// this Swift only runs inside the app.
describe("the iOS player's external display", () => {
  test("is let go when the player's screen closes, picture in picture included", () => {
    expect(
      body(screen, "override func viewWillDisappear(_ animated: Bool) {"),
    ).toMatch(/if isBeingDismissed \{ releaseExternalDisplay\(\) \}/);
  });

  test("is claimed each time the player's screen comes up", () => {
    expect(
      body(screen, "override func viewWillAppear(_ animated: Bool) {"),
    ).toContain("ExternalDisplayCoordinator.shared.attach(self)");
    expect(body(screen, "override func viewDidLoad() {")).not.toContain(
      "attach(self)",
    );
    expect(body(screen, "func setUpExternalDisplay() {")).not.toContain(
      "attach(self)",
    );
  });

  // The screen can come up again with the display claimed: a full screen view
  // over the player went away.
  test("is claimed once while the player's screen stays", () => {
    expect(body(coordinator, "func attach(")).toMatch(
      /^[^\n]*\n\t\tguard self\.client !== client else \{ return \}/,
    );
  });

  // The screen comes back before the window closes. Taken as closed, the video
  // went to the display, and its content source away, with the window still up.
  test("leaves the video in a picture in picture window still open", () => {
    expect(body(coordinator, "func attach(")).toContain(
      "pictureInPictureActive = client.isPictureInPictureActive",
    );
    expect(screen).toMatch(
      /var isPictureInPictureActive: Bool \{ viewModel\.isPipActive \}/,
    );
  });

  // The renderer turns the video off while nothing can show it, and no scene
  // notification follows the video from one screen to the other: a display gone
  // with the app away left it decoding for a screen nobody sees, and one gone in
  // front could leave it off.
  describe("asks again whether the video can be seen once it moved", () => {
    const engine = read("PlayerEngine.swift");

    test("after the layout, and only for a real move", () => {
      expect(
        body(
          screen,
          "func applyExternalDisplay(_ placement: ExternalDisplayPolicy.Placement) {",
        ),
      ).toMatch(
        /let previousHost = videoContainerView\.superview[\s\S]*moveVideoContainer\(to: [\s\S]*layoutVideo\(\)\s*if videoContainerView\.superview !== previousHost \{\s*rendering\?\.displayLayerDidMove\(toDevice: placement == \.device\)/,
      );
    });

    // The scene of a display that is just connecting is not in the foreground
    // yet: turned off there, the video would wait for its decoder in view.
    test("and turns it off only back on the device", () => {
      expect(
        body(engine, "func displayLayerDidMove(toDevice: Bool) {"),
      ).toMatch(
        /renderer\?\.layerMayBeVisible\(\)\s*if toDevice \{ renderer\?\.layerMayBeHidden\(\) \}/,
      );
    });
  });
});
