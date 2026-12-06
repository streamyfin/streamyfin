import { readFileSync } from "node:fs";
import { join } from "node:path";

// On iOS and tvOS 26 the renderer passes TrueHD and DTS through to the
// spatial output and turns that off while a speed, dialogue boost or mono
// downmix needs mpv's filters. A new passthrough list only matters to the
// track playing if it is TrueHD or DTS; re-selecting any other track rebuilds
// its decoder and output for nothing, and the audio drops out. Nothing here
// can run the player; what it pins is where the re-selection is decided.
const source = readFileSync(
  join(__dirname, "../ios/MPVLayerRenderer.swift"),
  "utf8",
).replace(/\/\/.*$/gm, "");

const update =
  source
    .split("private func updateSpatialAudioPassthrough(", 2)[1]
    ?.split(/\n {4}\}\n/, 1)[0] ?? "";

describe("spatial audio passthrough", () => {
  test("the renderer has the update", () => {
    expect(update).toContain('setProperty(name: "audio-spdif"');
  });

  test("a new list re-selects only a track passthrough applies to", () => {
    const reselect = update.indexOf('setProperty(name: "aid", value: "no")');
    const codecCheck = update.indexOf('"current-tracks/audio/codec"');

    expect(reselect).toBeGreaterThan(-1);
    expect(codecCheck).toBeGreaterThan(-1);
    expect(codecCheck).toBeLessThan(reselect);
  });
});
