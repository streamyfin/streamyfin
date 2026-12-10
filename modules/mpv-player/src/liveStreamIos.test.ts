import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (file: string) =>
  readFileSync(join(__dirname, "../ios", file), "utf8");

// The JS config has said which stream is a channel since the Android fix, and
// iOS dropped it: a channel opened as a film, with start=0 (a seek the stream
// cannot do), a bar over the few seconds read so far, skip buttons and the
// saved speed. This Swift only runs inside the app; the start option itself is
// checked by tests/native/MPVStartOptionTests.swift.
describe("iOS player on a Live TV channel", () => {
  test.each([
    [
      "the config record reads it from JS",
      "NativePlayer/PlayerConfig.swift",
      /@Field var isLive: Bool = false/,
    ],
    [
      "the JS player's view reads it from its source",
      "MpvPlayerModule.swift",
      /isLive: \(source\["isLive"\] as\? Bool\) \?\? false\s*\)\s*view\.setPendingLoad\(config\)/,
    ],
    [
      "the load config gets it",
      "NativePlayer/PlayerConfig.swift",
      /return VideoLoadConfig\(\s*url: videoURL,\s*requestedURL: url,[\s\S]*?isLive: isLive\s*\)/,
    ],
    [
      "the engine hands it to the renderer",
      "PlayerEngine.swift",
      /isLive: config\.isLive,\s*loadGeneration/,
    ],
    [
      "the embedded engine skips a repeat only when the playback mode also matches",
      "PlayerEngine.swift",
      /if !force && currentURL == config\.url && currentLoop == config\.loop\s*&& currentIsLive == config\.isLive \{\s*return\s*\}\s*currentURL = config\.url\s*currentLoop = config\.loop\s*currentIsLive = config\.isLive/,
    ],
    [
      "mpv opens it with no start",
      "MPVLayerRenderer.swift",
      /value: mpvStartOption\(startPosition: startPosition, isLive: isLive\)/,
    ],
    [
      "the lock screen shows it as live",
      "MPVNowPlayingManager.swift",
      /MPNowPlayingInfoPropertyIsLiveStream: true/,
    ],
    [
      "the picture in picture window drops its skip buttons",
      "PiPController.swift",
      /requiresLinearPlayback = live/,
    ],
    [
      "no seek reaches it",
      "NativePlayer/PlayerViewModel.swift",
      // Each comment line is read to its end once: `(\/\/.*\s*)*` backtracked
      // exponentially on a long run of `//`.
      /func seek\(to target: Double\) \{\s*(?:\/\/[^\n]*\n\s*)*guard target\.isFinite, !isLive else/,
    ],
    [
      "it plays at 1x, and the engine's and the group's rules still apply",
      "NativePlayer/PlayerViewModel.swift",
      /var canChangeSpeed: Bool \{\s*capabilities\.speed && !isSyncPlayActive && !isLive\s*\}/,
    ],
    [
      "it reports position and cache to JS with zero duration and progress",
      "NativePlayer/PlayerViewModel.swift",
      /let length = isLive \? 0 : duration[\s\S]*?"position": position,\s*"duration": length,\s*"progress": length > 0 \? position \/ length : 0,\s*"cacheSeconds": cacheSeconds,/,
    ],
  ])("%s", (_why, file, pattern) => {
    expect(source(file)).toMatch(pattern);
  });
});
