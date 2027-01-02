import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(
  join(__dirname, "../ios/PiPController.swift"),
  "utf8",
);
const engineSource = readFileSync(
  join(__dirname, "../ios/PlayerEngine.swift"),
  "utf8",
);
const rendererSource = readFileSync(
  join(__dirname, "../ios/MPVLayerRenderer.swift"),
  "utf8",
);
const embeddedHostSource = readFileSync(
  join(__dirname, "../ios/MpvPlayerView.swift"),
  "utf8",
);
const moduleSource = readFileSync(
  join(__dirname, "../ios/MpvPlayerModule.swift"),
  "utf8",
);
const nativeHostSource = readFileSync(
  join(__dirname, "../ios/NativePlayer/NativePlayerViewController.swift"),
  "utf8",
);
const engineInitializer =
  engineSource
    .split("override init() {", 2)[1]
    ?.split(
      "\n\t#if os(iOS)\n\t@objc private func handleDidBecomeActive",
      1,
    )[0] ?? "";
const methodSection = (start: string, end: string) =>
  engineSource.split(start, 2)[1]?.split(end, 1)[0] ?? "";
// A call that is only commented out must not satisfy a spec.
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*/g, "");
const playbackRestartMethod = methodSection(
  "func rendererPlaybackDidRestart(",
  "\n\tfunc rendererDidReachEnd(",
);
const manualStartMethod = methodSection(
  "func startPictureInPicture()",
  "\n\tfunc stopPictureInPicture()",
);

describe("iOS automatic PiP lifecycle", () => {
  test("keeps automatic PiP enabled while AVKit prepares the source", () => {
    expect(source).toMatch(
      /func setAutoStartEnabled\(_ enabled: Bool\)[\s\S]*canStartPictureInPictureAutomaticallyFromInline = enabled/,
    );
  });

  test("creates the controller only after the first rendered frame", () => {
    expect(engineInitializer).toContain("renderer = MPVLayerRenderer");
    expect(engineInitializer).not.toMatch(
      /PiPController\(\s*sampleBufferDisplayLayer:/,
    );
    expect(rendererSource).toContain(
      "func rendererPlaybackDidRestart(_ renderer: MPVLayerRenderer, loadGeneration: UInt)",
    );
    expect(rendererSource).toMatch(
      /case MPV_EVENT_PLAYBACK_RESTART:[\s\S]*rendererPlaybackDidRestart/,
    );
    expect(engineSource).toMatch(
      /func rendererPlaybackDidRestart[\s\S]*hasRenderedFirstFrame = true[\s\S]*reconcilePictureInPictureState\(\)/,
    );
    expect(engineSource).toMatch(
      /private func reconcilePictureInPictureState[\s\S]*isPictureInPictureHostVisible[\s\S]*pictureInPictureAutoStartEnabled[\s\S]*hasRenderedFirstFrame[\s\S]*PiPController\(/,
    );
    expect(source).toMatch(
      /init\([\s\S]*delegate: PiPControllerDelegate[\s\S]*self\.delegate = delegate[\s\S]*setupPictureInPicture\(\)/,
    );
    expect(embeddedHostSource).toMatch(
      /override func didMoveToWindow\(\)[\s\S]*setPictureInPictureHostVisible\(window != nil\)/,
    );
    expect(nativeHostSource).toMatch(
      /override func viewDidAppear\(_ animated: Bool\)[\s\S]*setPictureInPictureHostVisible\(true\)/,
    );
  });

  test("has no readiness polling or re-arm workaround", () => {
    expect(source).not.toContain("pictureInPicturePossibleObservation");
    expect(source).not.toContain("refreshAutoStartEligibility");
    expect(engineSource).not.toContain("isPlaybackReadyForPictureInPicture");
    expect(rendererSource).not.toContain("hasReportedFirstFrame");
  });

  test("rejects readiness from older loads without disabling manual PiP", () => {
    // A start is matched to its load by the playlist entry mpv names, which
    // the loadfile reply (tagged with the load's generation) recorded.
    expect(rendererSource).toMatch(
      /\["loadfile", target, "replace"\], replyUserdata: UInt64\(loadGeneration\)/,
    );
    expect(rendererSource).toMatch(
      /case MPV_EVENT_COMMAND_REPLY:[\s\S]*pendingLoads\[index\]\.entryId = Self\.playlistEntryId\(in: reply\.result\)/,
    );
    expect(rendererSource).toMatch(
      /case MPV_EVENT_START_FILE:[\s\S]*playlist_entry_id[\s\S]*pendingLoads\.firstIndex\(where: \{ \$0\.entryId == entryId \}\)[\s\S]*activeLoadGeneration = pendingLoads\[index\]\.generation/,
    );
    expect(playbackRestartMethod).toMatch(
      /loadGeneration: UInt[\s\S]*guard loadGeneration == self\.loadGeneration/,
    );
    expect(manualStartMethod).toMatch(
      /guard isPictureInPictureHostVisible, hasRenderedFirstFrame/,
    );
    expect(manualStartMethod).toContain(
      "reconcilePictureInPictureState(allowManualStart: true)",
    );
    expect(engineSource).toMatch(
      /pictureInPictureAutoStartEnabled \|\| allowManualStart/,
    );
  });
});

// AVKit never stops a sample-buffer PiP on its own: back in the app, the
// player sat behind "This video is playing in picture in picture" until the
// window's own button was found.
describe("iOS return to the app", () => {
  const foregroundHandler = methodSection(
    "@objc private func handleWillEnterForeground()",
    "\n\t}",
  );
  const activeHandler = methodSection(
    "@objc private func handleDidBecomeActive()",
    "\n\t}",
  );
  const bringBack = methodSection(
    "func bringPlayerBackFromPictureInPicture()",
    "\n\t}",
  );
  const didStop = methodSection("didStopPictureInPicture: Bool) {", "\n\t}");

  test("brings the player back out of its window", () => {
    expect(engineSource).toMatch(
      /selector: #selector\(handleWillEnterForeground\),\s*name: UIApplication\.willEnterForegroundNotification/,
    );
    expect(activeHandler).toContain("bringPlayerBackFromPictureInPicture()");
    expect(bringBack).toContain("stopPictureInPicture()");
  });

  // On an iPhone, a stop asked for on willEnterForeground never reached AVKit:
  // no "will stop", the window stayed over the app. The app is still in the
  // background there, so the stop waits for it to be active.
  test("stops it once the app is active, not on the way back", () => {
    expect(foregroundHandler).not.toContain("stopPictureInPicture()");
    expect(foregroundHandler).toContain("isReturningFromBackground = true");
    expect(activeHandler).toMatch(
      /isReturningFromBackground[\s\S]*bringPlayerBackFromPictureInPicture\(\)/,
    );
  });

  // Control Center or an alert makes the app inactive without leaving it:
  // an in-app PiP must survive them.
  test("only after a return from the background", () => {
    expect(activeHandler).toMatch(
      /isReturningFromBackground = false[\s\S]*else if returning[\s\S]*bringPlayerBackFromPictureInPicture\(\)/,
    );
  });

  // Coming back is a restore, not a close: a SyncPlay member stays in its group.
  test("stops it as a restore", () => {
    expect(bringBack).toMatch(
      /pictureInPictureStopIsRestore = true[\s\S]*stopPictureInPicture\(\)/,
    );
  });

  // The native player closes its screen while the window plays over the app:
  // the video needs it back first, to have a place to come back to. Without
  // one the window stays, rather than leave a sound with no player.
  test("stops it once the player's screen is there", () => {
    expect(bringBack).toMatch(
      /askHostForScreen \{[\s\S]*guard let self, isThere[\s\S]*pictureInPictureStopIsRestore = true[\s\S]*stopPictureInPicture\(\)/,
    );
  });

  // AVKit waits for the answer, and closes the window on a no.
  test("answers the window's own button once the player's screen is there", () => {
    const restore = methodSection(
      "restoreUserInterfaceForPictureInPictureStop completionHandler: @escaping (Bool) -> Void) {",
      "\n\t}",
    );
    expect(restore).toMatch(
      /pictureInPictureStopIsRestore = true[\s\S]*askHostForScreen \{[\s\S]*if !isThere \{[^}]*pictureInPictureStopIsRestore = false[\s\S]*completionHandler\(isThere\)/,
    );
  });

  // A host that was never asked keeps its screen: the JS player's view.
  test("asks the host for its screen, there at once without a host", () => {
    const ask = methodSection("private func askHostForScreen(", "\n\t}");
    expect(ask).toMatch(
      /guard let delegate else \{ return completion\(true\) \}\s*delegate\.engine\(self, needsScreen: completion\)/,
    );
  });

  // A stop AVKit never started leaves the restore mark up. Leaving the app
  // again drops it, or a later close of the window would read as a restore
  // and keep a SyncPlay member in its group.
  test("drops a restore AVKit never started once the app leaves", () => {
    const resignHandler = methodSection(
      "@objc private func handleWillResignActive()",
      "\n\t}",
    );
    expect(resignHandler).toMatch(
      /if !isPictureInPictureStopping \{\s*pictureInPictureStopIsRestore = false/,
    );
  });

  // handleDidBecomeActive leaves the subtitles alone while the window is up,
  // so a restore that ends after it must put them back itself.
  test("puts the subtitles back when the window closes into the app", () => {
    expect(didStop).toMatch(
      /if pictureInPictureStopIsRestore \{\s*renderer\?\.restoreSubtitlesAfterForeground\(\)[\s\S]*pictureInPictureStopIsRestore = false/,
    );
  });
});

// Nobody told JS that the file had ended: the window of a film that was over
// stayed on screen, black.
describe("iOS end of the video in the JS player", () => {
  const hostMethod = (start: string) =>
    withoutComments(
      embeddedHostSource.split(start, 2)[1]?.split("\n\t}", 1)[0] ?? "",
    );

  test("tells JS, with whether the video is in its window", () => {
    expect(embeddedHostSource).toContain(
      "let onPlaybackEnd = EventDispatcher()",
    );
    expect(moduleSource).toMatch(/Events\("onLoad",[^)]*"onPlaybackEnd"/);
    expect(hostMethod("func engineDidReachEnd(")).toMatch(
      /onPlaybackEnd\(\[\s*"isInPictureInPicture": isInPictureInPicture/,
    );
  });

  // AVKit reports the window inactive behind a locked screen, where it is only
  // hidden: from its "did start" to its "did stop", it is there.
  test("counts a window hidden by the lock screen", () => {
    expect(hostMethod("didChangePictureInPicture isActive: Bool) {")).toContain(
      "isInPictureInPicture = isActive",
    );
    expect(hostMethod("func engineDidReachEnd(")).not.toContain(
      "isPictureInPictureActive()",
    );
  });

  // Asked back by the viewer as it ends, the video lands in the player. A
  // return AVKit was asked for and dropped leaves the window up: it counts.
  test("does not count a window on its way back to the player", () => {
    const reachedEnd = hostMethod("func engineDidReachEnd(");
    expect(reachedEnd).toMatch(
      /let isReturning = self\.engine\.isPictureInPictureStopping && self\.engine\.pictureInPictureStopIsRestore/,
    );
    expect(reachedEnd).toContain("isInPictureInPicture && !isReturning");
  });

  test("tells JS when the window is still opening", () => {
    expect(hostMethod("func engineDidReachEnd(")).toContain(
      '"isPictureInPictureStarting": self.engine.isPictureInPictureStarting',
    );
  });
});

// The handoff holds a snapshot over the hidden display layer: whatever takes the
// video away before it finishes has to end it.
describe("iOS picture in picture handoff cut short", () => {
  const ending = withoutComments(
    methodSection("private func endPictureInPictureHandoff() {", "\n\t}"),
  );

  // AVKit takes the video from the layer, under the old snapshot.
  test("ends it first when a new picture in picture starts", () => {
    const willStart = withoutComments(
      methodSection("willStartPictureInPicture: Bool) {", "\n\t}"),
    );
    const firstCode = willStart.trim();
    expect(firstCode.startsWith("endPictureInPictureHandoff()")).toBe(true);
    expect(ending).toContain("finishPictureInPictureHandoff()");
  });

  // The controller is gone, so a "did stop" still to come never arrives, and the
  // snapshot would sit over the next item until the backstop. AVKit announces the
  // stop inside the call that asks for it, which can start one: it ends after that.
  test.each(["func destroy() {", "func shutdown() {"])(
    "ends it once %s has dropped the controller",
    (start) => {
      const teardown = withoutComments(methodSection(start, "\n\t}"));
      expect(teardown).toMatch(
        /pipController = nil\s*endPictureInPictureHandoff\(\)/,
      );
    },
  );

  // A stop announced after the teardown finds no controller to hear "did stop" from.
  test("starts none for a controller the engine dropped", () => {
    const willStop = withoutComments(
      methodSection("willStopPictureInPicture: Bool) {", "\n\t}"),
    );
    expect(willStop).toMatch(
      /if pictureInPictureStopIsRestore, controller === pipController \{\s*startPictureInPictureHandoff\(\)/,
    );
  });

  // Without it Core Animation brings an HDR frame down to SDR, and the picture
  // changes brightness while the snapshot is up.
  test("shows the snapshot in the video layer's dynamic range", () => {
    const tick = withoutComments(
      methodSection("func pictureInPictureHandoffTick() {", "\n\t}"),
    );
    const finish = withoutComments(
      methodSection("private func finishPictureInPictureHandoff() {", "\n\t}"),
    );
    expect(tick).toContain(
      "container.wantsExtendedDynamicRangeContent = displayLayer.wantsExtendedDynamicRangeContent",
    );
    expect(finish).toContain(
      "displayLayer.superlayer?.wantsExtendedDynamicRangeContent = false",
    );
  });

  // The native player loads the next item on the same engine, with no destroy():
  // the last frame of the previous one would stay over it.
  test("ends it when another source replaces the one it shows", () => {
    const load = withoutComments(methodSection("func loadVideo(", "\n\t}"));
    expect(load).toMatch(
      /return\s*\}\s*currentURL = [\s\S]*endPictureInPictureHandoff\(\)[\s\S]*renderer\?\.load\(/,
    );
  });
});

// Regression: the display layer's timebase was rewritten as picture in picture
// started, backwards, and the frames mpv had already queued froze the picture.
describe("iOS picture in picture clock", () => {
  const iosDirectory = join(__dirname, "../ios");
  const timebaseWrites = (code: string) =>
    code.match(/CMTimebaseSet\w+(?=\()/g) ?? [];

  test("is written only as it is created", () => {
    const everyWrite = readdirSync(iosDirectory, {
      recursive: true,
      encoding: "utf8",
    })
      .filter((file) => file.endsWith(".swift"))
      .flatMap((file) =>
        timebaseWrites(
          withoutComments(readFileSync(join(iosDirectory, file), "utf8")),
        ),
      );
    const setup =
      withoutComments(source)
        .split("private func setupTimebase() {", 2)[1]
        ?.split("\n    }")[0] ?? "";

    expect(timebaseWrites(setup)).toEqual([
      "CMTimebaseSetTime",
      "CMTimebaseSetRate",
    ]);
    expect(everyWrite).toEqual(timebaseWrites(setup));
  });

  // The window learns the position from the time range instead, asked again
  // even before picture in picture counts as active.
  test.each(["willStartPictureInPicture", "didStartPictureInPicture"])(
    "hands AVKit the time range at %s",
    (callback) => {
      const section = methodSection(`${callback}: Bool) {`, "\n\t}");
      expect(withoutComments(section)).toContain(
        "pipController?.updatePlaybackState(force: true)",
      );
    },
  );

  // mpv's duration for a live stream is how far it has read: it grows with every
  // tick, and the range sent has none.
  test("does not send the range again as a live stream is read", () => {
    const tick = withoutComments(
      methodSection("didUpdatePosition position: Double", "\n\t}"),
    );
    expect(tick).toMatch(
      /let durationChanged = !currentIsLive && abs\(duration - cachedDuration\)/,
    );
  });
});
