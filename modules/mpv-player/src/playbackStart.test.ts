import { readFileSync } from "node:fs";
import { join } from "node:path";

const renderer = readFileSync(
  join(__dirname, "../ios/MPVLayerRenderer.swift"),
  "utf8",
);
/** What the renderer does on an mpv event, without its comments. */
const onEvent = (name: string) =>
  (
    renderer
      .split(`case MPV_EVENT_${name}:`, 2)[1]
      ?.split(/\n {8}case MPV_EVENT_/, 1)[0] ?? ""
  ).replace(/\/\/.*$/gm, "");

// FILE_LOADED is the demuxer opening: the first frame can come many seconds
// later. Ending the loading there ran the clock over a black screen.
// The rule is MpvPlaybackStart's, and MpvPlaybackStartTests replays it. The
// renderer needs mpv, so its Swift only runs inside the app.
describe("the loading of a file the iOS player opens", () => {
  test("goes on when the file is loaded", () => {
    const fileLoaded = onEvent("FILE_LOADED");
    expect(fileLoaded).toContain("isReadyToSeek = true");
    expect(fileLoaded).not.toMatch(
      /reportLoading|didChangeLoading|playbackStart/,
    );
  });

  test("ends as the restart says", () => {
    expect(onEvent("PLAYBACK_RESTART")).toMatch(
      /let restart = playbackStart\.playbackRestarted\(loadPending: isLoadPending\)[\s\S]*reportLoading\(restart\.loading\)/,
    );
  });
});
