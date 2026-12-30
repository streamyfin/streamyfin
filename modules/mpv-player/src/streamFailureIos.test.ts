import { readFileSync } from "node:fs";
import { join } from "node:path";

const withoutComments = (source: string) => source.replace(/\/\/.*$/gm, "");
const source = (...file: string[]) =>
  withoutComments(readFileSync(join(__dirname, "../ios", ...file), "utf8"));
const section = (text: string, start: string, end: string) =>
  text.split(start, 2)[1]?.split(end, 1)[0] ?? "";

const renderer = source("MPVLayerRenderer.swift");
const audioEngine = source("Audio", "AudioEngine.swift");

// This Swift only runs inside the app: what it calls is run by
// tests/native/LogRedactionTests.swift and tests/native/MpvTlsOptionsTests.swift.
describe("a stream mpv cannot open on iOS", () => {
  // mpv writes "Failed to open <address>" as an error, the session's token in
  // the query, and the app log can be exported.
  test.each([
    ["the video player", renderer, "default:"],
    ["the audio engine", audioEngine, "default:"],
  ])("%s masks mpv's lines before they reach the app log", (_, text, end) => {
    const logMessage = section(text, "case MPV_EVENT_LOG_MESSAGE:", end);

    expect(logMessage).toMatch(
      /let text = LogRedaction\.redactCredentials\(\s*String\(cString: [\w.]+\.text\)/,
    );
    expect(logMessage.match(/\.text\b/g)).toHaveLength(1);
  });

  // Asked on the player's queue, a server that is down held the pause, the
  // stop and the next load for ten seconds.
  test.each([
    ["the video player", renderer],
    ["the audio engine", audioEngine],
  ])("%s does not wait for the server on its own queue", (_, text) => {
    const calls = text.match(/refreshIfChanged\([^\n]*/g) ?? [];

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/, on: queue\) \{ \[weak self\] refreshed in$/);
  });

  // mpv goes on to the file queued behind the one that failed. Left to it, the
  // next track would play while the engine still opens this one.
  test("the audio engine stops mpv while it asks, and drops an answer that comes too late", () => {
    const retry = section(
      audioEngine,
      "\tprivate func retryAfterTlsFailure(",
      "\n\t}\n",
    );
    const stop = section(audioEngine, "\tfunc stop() {", "\n\t}\n");

    expect(retry).toMatch(
      /command\(handle, \["stop"\]\)\s*entryTracks\.dropAll\(\)[\s\S]*refreshIfChanged\(/,
    );
    expect(retry).toMatch(
      /refreshed in\s*guard let self, self\.mpv == handle, self\.opens == thisOpen else \{ return \}/,
    );
    expect(stop).toMatch(/opens \+= 1/);
  });

  // FILE_LOADED and the position name no entry: those of the next track, which
  // mpv had gone on to, would show the failed one as playing.
  test("the audio engine ignores what mpv says of a file it dropped", () => {
    const handle = section(
      audioEngine,
      "\tprivate func handle(_ event: mpv_event) {",
      "\n\t}\n",
    );

    expect(handle).toMatch(
      /case MPV_EVENT_START_FILE:[^\n]*\n[^\n]*playlist_entry_id\s*entryTracks\.fileStarted\(entry\)/,
    );
    for (const event of [
      "FILE_LOADED",
      "PLAYBACK_RESTART",
      "PROPERTY_CHANGE",
    ]) {
      expect(handle).toMatch(
        new RegExp(
          `case MPV_EVENT_${event}:\\s*guard !entryTracks\\.droppedFileOpen\\b`,
        ),
      );
    }
  });
});
