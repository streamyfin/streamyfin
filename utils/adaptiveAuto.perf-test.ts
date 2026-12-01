import { measureFunction } from "reassure";
import { AdaptiveAuto } from "./adaptiveAuto";

// Auto during a two-hour film: a progress tick a second, with the buffer
// slowly growing, dipping where the link sags, and a couple of stalls where
// the cache runs dry — the shape the player feeds AdaptiveAuto for a whole
// playback. Each tick slides the throughput window and re-evaluates.
const SECONDS = 7_200;

test("a two-hour adaptive auto-bitrate session", async () => {
  await measureFunction(
    () => {
      const adaptive = new AdaptiveAuto({
        ceiling: 20_000_000,
        ratio: 0.8,
      });
      adaptive.startStream({
        now: 0,
        cap: 8_000_000,
        streamBitrate: 8_000_000,
        mediaBitrate: 40_000_000,
        cacheTarget: 30,
      });

      for (let second = 1; second <= SECONDS; second++) {
        const now = second * 1_000;
        // The buffer drifts: mostly near the target, a sag every couple of
        // minutes, twice deep enough to run it dry.
        const sagged = second % 150 < 20;
        const dry =
          (second > 2_000 && second < 2_010) ||
          (second > 5_000 && second < 5_012);
        const cacheSeconds = dry
          ? 0.5
          : sagged
            ? 8 + (second % 7)
            : Math.min(30, 20 + (second % 11));

        adaptive.tick({
          now,
          position: second,
          duration: SECONDS,
          cacheSeconds,
        });
        if (second % 5 === 0) {
          adaptive.state(now, true, second % 200 < 10);
        }
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
