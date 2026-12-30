import { readFileSync } from "node:fs";
import { join } from "node:path";

// resolveMpvHwdec has its JVM test. This covers the engine still asking it, at
// start and for every file, and the fields that carry the answer to it.
const read = (file: string) =>
  readFileSync(
    join(__dirname, "../android/src/main/java/expo/modules/mpvplayer", file),
    "utf8",
  );
const renderer = read("MPVLayerRenderer.kt");

describe("mpv's decoding mode on Android", () => {
  test("is resolved at start and for each file, never written by hand", () => {
    expect(renderer.match(/resolveMpvHwdec\(/g)).toHaveLength(2);
    expect(renderer).not.toMatch(/"hwdec", "/);
  });

  test("is set before the file it is for is opened", () => {
    const load = renderer.slice(renderer.indexOf("override fun load("));
    const set = load.indexOf('setPropertyString("hwdec"');
    expect(set).toBeGreaterThan(0);
    expect(set).toBeLessThan(load.indexOf('"loadfile"'));
  });

  // The engine loads the file again after a lost video output. Without the
  // mode, an 8K film would come back copying every frame.
  test("is kept when the engine loads the same file again", () => {
    const reloads = [
      ...renderer.matchAll(/VideoLoadConfig\(\n[\s\S]*?\n\s+\),/g),
    ];
    expect(reloads).toHaveLength(2);
    for (const [reload] of reloads) expect(reload).toContain("hwdec = ");
  });

  test("reaches the engine from both players", () => {
    expect(read("MpvPlayerModule.kt")).toContain(
      'hwdec = source["hwdec"] as? String',
    );
    const config = read("nativeplayer/PlayerConfig.kt");
    expect(config).toContain("@Field var hwdec: String?");
    expect(config).toContain("hwdec = hwdec");
  });
});
