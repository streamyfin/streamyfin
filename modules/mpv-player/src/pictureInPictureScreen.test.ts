import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (file: string) =>
  readFileSync(join(__dirname, "../ios/NativePlayer", file), "utf8");
const session = read("NativePlayerSession.swift");
const viewModel = read("PlayerViewModel.swift");
const screen = read("NativePlayerViewController.swift");
const nativeModule = read("NativePlayerModule.swift");

/** A member's body, from its first line to the brace that closes it. */
const body = (source: string, start: string, end = "\n\t}") =>
  source.split(start, 2)[1]?.split(end, 1)[0] ?? "";

// The player's picture in picture button left the player's screen behind its
// window, empty but for "This video is playing in picture in picture". The
// screen now closes over the page it covered and comes back with the video, as
// Apple's own player does. When it does is tests/native/PictureInPictureScreenTests.swift;
// this Swift only runs inside the app.
describe("the iOS player's screen in picture in picture", () => {
  const windowChanges = body(session, "private func followPictureInPicture()");
  const takeAway = body(session, "private func takeScreenAway()");
  const showAgain = body(session, "private func showScreenAgain(");

  test("closes when the window opens over the app", () => {
    expect(windowChanges).toMatch(
      /windowOpened\(appIsActive: UIApplication\.shared\.applicationState == \.active\) \{\s*self\.takeScreenAway\(\)/,
    );
  });

  // Closed at "did start", the screen left iOS's grey "playing in picture in
  // picture" in view for most of a second first.
  describe("leaves as AVKit starts the window, for the player's button", () => {
    const engine = readFileSync(
      join(__dirname, "../ios/PlayerEngine.swift"),
      "utf8",
    );
    const protocols = readFileSync(
      join(__dirname, "../ios/PlayerEngineProtocols.swift"),
      "utf8",
    );
    const pip = readFileSync(
      join(__dirname, "../ios/PiPController.swift"),
      "utf8",
    );
    const willStart = body(
      session,
      "viewModel.onPictureInPictureWillStart = {",
      "\n\t\t}\n",
    );

    test("the engine tells a start it asked for from AVKit's own", () => {
      expect(body(pip, "func startPictureInPicture() -> Bool {")).toMatch(
        /guard pipController\.isPictureInPicturePossible else \{[\s\S]*return false[\s\S]*pipController\.startPictureInPicture\(\)\s*return true/,
      );
      // Set before AVKit is asked: its "will start" can come from inside the
      // call.
      expect(body(engine, "func startPictureInPicture() {")).toMatch(
        /isPictureInPictureRequested = true\s*if !pipController\.startPictureInPicture\(\) \{ isPictureInPictureRequested = false \}/,
      );
      expect(
        body(
          engine,
          "func pipController(_ controller: PiPController, willStartPictureInPicture: Bool) {",
        ),
      ).toMatch(
        /let isRequested = isPictureInPictureRequested\s*isPictureInPictureRequested = false[\s\S]*delegate\?\.engine\(self, willStartPictureInPicture: isRequested\)/,
      );
      // A start AVKit never answered must not pass a later automatic one,
      // going home, for the button.
      expect(
        body(engine, "@objc private func handleWillResignActive() {"),
      ).toContain("isPictureInPictureRequested = false");
    });

    // The old JS player's host never closes its screen.
    test("only the native player's host hears it", () => {
      expect(
        body(protocols, "extension PlayerEngineDelegate {", "\n}\n"),
      ).toMatch(
        /func engine\(_ engine: TransportEngine, willStartPictureInPicture isRequested: Bool\) \{\}/,
      );
      expect(
        body(viewModel, "willStartPictureInPicture isRequested: Bool) {"),
      ).toMatch(
        /guard !isTearingDown else \{ return \}\s*onPictureInPictureWillStart\?\(isRequested\)/,
      );
    });

    test("times out automatic starts too, even when the screen stays up", () => {
      expect(willStart).toMatch(
        /if self\.pipScreen\.windowWillOpen\(\s*isRequested: isRequested, appIsActive: UIApplication\.shared\.applicationState == \.active\s*\) \{\s*self\.takeScreenAway\(\)\s*\}[\s\S]*let start = self\.pipScreen\.start/,
      );
    });

    // No screen and no window: the video would play on with nothing to show it.
    test("brings the screen back for a window that fails to open", () => {
      expect(windowChanges).toMatch(
        /windowClosed\(isRestore: isRestore\) \{[\s\S]*\} else if self\.pipScreen\.windowFailedToOpen\(\), self\.pipScreen\.isAway \{\s*self\.bringScreenBack\(suspended: suspended\)/,
      );
    });

    test("expires only the matching engine start before restoring the screen", () => {
      expect(willStart).toMatch(
        /let start = self\.pipScreen\.start[\s\S]*PlayerConstants\.pipWindowOpenTimeout[\s\S]*windowFailedToOpen\(start: start\) else \{ return \}\s*self\.rendering\?\.expirePictureInPictureStart\(\)[\s\S]*if self\.pipScreen\.isAway \{ self\.bringScreenBack\(suspended: suspended\)/,
      );
      expect(willStart).toMatch(
        /expirePictureInPictureStart\(\)\s*let suspended = UIApplication\.shared\.applicationState == \.background\s*&& self\.viewModel\.syncPlayDidEnterBackground\(\)/,
      );
    });

    test("backgrounding after a silent start failure can suspend SyncPlay", () => {
      expect(body(viewModel, "func syncPlayDidEnterBackground()")).toMatch(
        /isPictureInPictureActive\(\) != true,[\s\S]*isPictureInPictureStarting != true[\s\S]*withdrawFromSyncPlay\(\)/,
      );
      expect(engine).toContain(
        "isPictureInPictureStarting: Bool { pipStart == .starting }",
      );
      expect(body(engine, "func expirePictureInPictureStart()")).toContain(
        "pipStart.expire()",
      );
      expect(body(engine, "didStartPictureInPicture: Bool) {")).toMatch(
        /guard pipStart\.finish\(opened: didStartPictureInPicture\) else \{ return \}[\s\S]*didChangePictureInPicture: didStartPictureInPicture/,
      );
    });

    // The session plays on through it, from where it was.
    test("closes the player only when the screen cannot come back", () => {
      expect(body(session, "private func bringScreenBack(")).toMatch(
        /showScreenAgain \{ \[weak self\] isThere in\s*if !isThere \{ self\?\.dismiss\(reason: suspended \? \.programmatic : \.closeButton\) \}/,
      );
    });
  });

  test("closes alone: the playback goes on", () => {
    expect(takeAway).toContain("dismiss(animated: true)");
    expect(takeAway).not.toMatch(
      /engine|stopPictureInPicture|onDismiss|viewController = nil/,
    );
  });

  // As for a player that closes: told first, JS frees the orientation while
  // the screen still holds its own, and iOS only reads it again when asked.
  test("gives the page its orientation back", () => {
    expect(takeAway).toMatch(
      /emit\("onPlayerScreenChange", \["isShown": false\]\)[\s\S]*dismiss\(animated: true\) \{[\s\S]*setNeedsUpdateOfSupportedInterfaceOrientations\(\)/,
    );
  });

  test("comes back as it was, without animation, before AVKit gets its answer", () => {
    expect(showAgain).toMatch(
      /present\(vc, animated: false\) \{ completion\(true\) \}[\s\S]*emit\("onPlayerScreenChange", \["isShown": true\]\)/,
    );
  });

  // Back through the app icon, the player asks for its screen, then AVKit asks
  // again for the stop that follows.
  test("is not shown twice", () => {
    expect(showAgain).toMatch(
      /guard pipScreen\.isAway else \{ return completion\(true\) \}[\s\S]*present\(vc/,
    );
  });

  // A Play that opened its resume question as the window's return button was
  // pressed: UIKit puts a presentation off, without a word, while the page opens
  // or closes something of its own, and asked again it throws. The app crashed.
  test("asks only a page that is still", () => {
    expect(body(session, "private func stillPresenter()")).toMatch(
      /let presenter = resolvePresenter\(\), !presenter\.isBeingPresented,\s*presenter\.presentedViewController == nil, presenter\.transitionCoordinator == nil/,
    );
    expect(showAgain).toMatch(
      /if !isScreenUp, let presenter = stillPresenter\(\) \{\s*presenter\.present\(vc/,
    );
  });

  test("waits for the page for as long as AVKit does, then says no", () => {
    expect(showAgain).toMatch(
      /present\(vc[\s\S]*if isScreenUp \{[\s\S]*cameBack\(\)[\s\S]*return[\s\S]*guard attemptsLeft > 1 else \{[\s\S]*completion\(false\)[\s\S]*asyncAfter[\s\S]*showScreenAgain\(attemptsLeft: attemptsLeft - 1/,
    );
  });

  test("stays away once the player closes", () => {
    expect(showAgain).toMatch(
      /^[\s\S]*?guard !isDismissing, let vc = viewController else \{ return completion\(false\) \}[\s\S]*present\(vc/,
    );
    expect(
      body(viewModel, "needsScreen completion: @escaping (Bool) -> Void) {"),
    ).toMatch(/guard !isTearingDown, let onScreenNeeded/);
  });

  // The engine still reports the stop when the window says it closed.
  test("closes the player with its window", () => {
    expect(windowChanges).toMatch(
      /windowClosed\(isRestore: isRestore\) \{[\s\S]*DispatchQueue\.main\.async \{[^}]*dismiss\(reason: suspended \? \.programmatic : \.closeButton\)/,
    );
  });

  // UIKit drops a dismissal asked for during another: the player would never
  // have ended, its sound left playing.
  test("lets a Stop during its fade end the player", () => {
    expect(body(session, "func dismiss(reason: PlayerDismissReason")).toMatch(
      /vc\.isBeingDismissed, let transition = vc\.transitionCoordinator[\s\S]*finish\(\)[\s\S]*return/,
    );
  });

  // A background close must preserve automatic rejoin. A restore keeps playing.
  test("suspends before dismissing a closed background window or recovering a failed start", () => {
    expect(
      body(viewModel, "didChangePictureInPicture isActive: Bool) {"),
    ).toMatch(
      /let isRestore = rendering\?\.pictureInPictureStopIsRestore == true\s*let suspended = !isActive && isSyncPlayActive && \(!windowWasOpen \|\| !isRestore\)\s*&& UIApplication\.shared\.applicationState == \.background\s*if suspended \{ withdrawFromSyncPlay\(\) \}\s*onPictureInPictureChanged\?\(isActive, isRestore, suspended\)/,
    );
  });

  // The controls hide a few seconds after the button: they took the status bar
  // of the page with them.
  test("leaves the page its status bar", () => {
    expect(
      body(screen, "viewModel.$controlsVisible", ".store(in: &cancellables)"),
    ).toMatch(
      /guard let self, self\.isViewVisible else \{ return \}[\s\S]*setStatusBarHidden\(!visible/,
    );
  });

  // In the background AVKit drops the stop, and the screen would come back
  // behind the window. The return to the app brings it back then.
  test("comes back for a Play on a page, with the app on screen", () => {
    expect(nativeModule).toMatch(
      /AsyncFunction\("showPlayer"\) \{[\s\S]*?self\.session\?\.showPlayer\(\)/,
    );
    expect(body(session, "func showPlayer()")).toMatch(
      /guard pipScreen\.isAway, UIApplication\.shared\.applicationState == \.active else \{ return \}\s*rendering\?\.bringPlayerBackFromPictureInPicture\(\)/,
    );
  });

  test("tells JS where it is", () => {
    expect(body(nativeModule, "Events(", "\n\t\t)")).toContain(
      '"onPlayerScreenChange"',
    );
  });

  // Music or a book started over the film may already play when the player
  // closes: its teardown would deactivate the audio session under them.
  test("leaves the audio session to music or a book that takes over", () => {
    const engine = readFileSync(
      join(__dirname, "../ios/PlayerEngine.swift"),
      "utf8",
    );
    expect(nativeModule).toMatch(
      /AsyncFunction\("handAudioOver"\) \{ \(\) -> Bool in\s*#if os\(iOS\)\s*return self\.session\?\.handAudioOver\(\) \?\? false\s*#else\s*return false\s*#endif\s*\}\.runOnQueue\(\.main\)/,
    );
    expect(body(session, "func handAudioOver() -> Bool")).toMatch(
      /guard !isDismissing, pipScreen\.isAway, let rendering else \{ return false \}\s*rendering\.handAudioOver\(\)\s*dismiss\(reason: \.closeButton\)\s*return true/,
    );
    expect(body(engine, "func handAudioOver()")).toMatch(
      /audioHandedOver = true[\s\S]*pause\(\)/,
    );
    expect(body(engine, "func shutdown()")).toMatch(
      /if !audioHandedOver \{ audioSession\.tearDown\(\) \}/,
    );
    expect(body(engine, "private func activateAudioSession(")).toMatch(
      /guard !isShutDown, !audioHandedOver else \{ return \}/,
    );
  });
});
