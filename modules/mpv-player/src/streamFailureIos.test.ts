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
// tests/native/LogRedactionTests.swift.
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
});
