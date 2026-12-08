import { measureFunction } from "reassure";
import { generateDownloadProfile } from "./download";
import { generateDeviceProfile } from "./native";

// The device profile goes out on every PlaybackInfo request — the profiles
// are generated once per playback, per download and on several settings
// surfaces. Each call rebuilds the whole profile tree: direct-play,
// transcoding and codec profiles for both players and every audio mode.

const OPTIONS = [
  { platform: "ios", player: "mpv", audioMode: "auto" },
  { platform: "ios", player: "mpv", audioMode: "passthrough" },
  { platform: "android", player: "exoplayer", audioMode: "auto" },
  { platform: "android", player: "exoplayer", audioMode: "5.1" },
] as const;

const ITERATIONS = 3;

test("generating the streaming and download device profiles", async () => {
  await measureFunction(
    () => {
      for (let i = 0; i < ITERATIONS; i++) {
        for (const options of OPTIONS) {
          generateDeviceProfile(options);
        }
        generateDownloadProfile("auto");
        generateDownloadProfile("stereo");
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
