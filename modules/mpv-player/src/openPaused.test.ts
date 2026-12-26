import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) =>
  readFileSync(join(__dirname, "..", path), "utf8");
const section = (source: string, start: string, end: string) =>
  source.split(start, 2)[1]?.split(end, 1)[0] ?? "";

/**
 * A film paused when its quality changes comes back with autoplay off. mpv
 * plays as soon as it starts, so not asking it to play leaves it playing: both
 * loads have to ask for the pause.
 */
describe("a source with autoplay off", () => {
  test("is paused by the embedded view on Android", () => {
    const load = section(
      read("android/src/main/java/expo/modules/mpvplayer/MpvPlayerView.kt"),
      "private fun loadVideoInternal(",
      "\n    }\n",
    );

    expect(load).toMatch(
      /renderer\?\.load\(config\)[\s\S]*if \(config\.autoplay[^{]*\{\s*play\(\)\s*\} else \{[^}]*renderer\?\.pause\(\)\s*\}/,
    );
  });

  // The view has no renderer until its surface is there: a play asked for
  // before that is only in intendedPlayState.
  test("plays on Android when the viewer asked for it before mpv existed", () => {
    const load = section(
      read("android/src/main/java/expo/modules/mpvplayer/MpvPlayerView.kt"),
      "private fun loadVideoInternal(",
      "\n    }\n",
    );

    expect(load).toMatch(
      /if \(config\.autoplay \|\| intendedPlayState\) \{\s*play\(\)/,
    );
  });

  // The media session asks for the audio focus on every "playing": told to
  // pause only once it plays, mpv would have stopped the music of another app.
  test("never plays on its way to the pause on Android", () => {
    const start = section(
      read("android/src/main/java/expo/modules/mpvplayer/MpvPlayerView.kt"),
      "private fun ensureRendererStarted(",
      "\n    }\n",
    );
    const options = section(
      read("android/src/main/java/expo/modules/mpvplayer/MPVLayerRenderer.kt"),
      "private fun startOwned(",
      "mpv.initialize()",
    );

    expect(start).toMatch(
      /renderer\?\.startPaused = pendingConfig\?\.autoplay == false[\s\S]*renderer\?\.start\(/,
    );
    expect(options).toContain(
      'if (startPaused) mpv.setOptionString("pause", "yes")',
    );
  });

  test("is paused by the engine on iOS and tvOS", () => {
    const load = section(
      read("ios/PlayerEngine.swift"),
      "\tfunc loadVideo(",
      "\n\t}\n",
    );

    expect(load).toMatch(
      /renderer\?\.load\([\s\S]*if config\.autoplay \{\s*resumePlayback\(\)\s*\} else \{[^}]*pause\(\)\s*\}/,
    );
  });
});
