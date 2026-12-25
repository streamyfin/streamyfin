import { measureFunction } from "reassure";
import { type AdaptiveAction, AdaptiveAuto } from "./adaptiveAuto";

// Auto during a two-hour film: a progress tick a second, with the buffer
// slowly growing, dipping where the link sags, and a couple of stalls where
// the cache runs dry — the shape the player feeds AdaptiveAuto for a whole
// playback. Each tick slides the throughput window and re-evaluates.
const SECONDS = 7_200;
const MEDIA_BITRATE = 40_000_000;
const STARTING_BITRATE = 8_000_000;
const MEASURED_BITRATE = 12_000_000;
const CACHE_TARGET = 30;
const SWAP_FAILURE_INTERVAL = 5;

const streamAt = (now: number, cap: number) => ({
  now,
  playMethod: "Transcode" as const,
  cap,
  streamBitrate: cap,
  mediaBitrate: MEDIA_BITRATE,
  cacheTarget: CACHE_TARGET,
});

test("a two-hour adaptive auto-bitrate session", async () => {
  await measureFunction(
    () => {
      const adaptive = new AdaptiveAuto({
        ceiling: 20_000_000,
        ratio: 0.8,
      });
      adaptive.startStream(streamAt(0, STARTING_BITRATE));

      let actionCount = 0;
      let streamSwaps = 0;
      const handleAction = (
        action: AdaptiveAction | null,
        now: number,
      ): void => {
        if (!action) return;
        actionCount += 1;
        if (action.kind === "probe") {
          handleAction(adaptive.probeResult(now, MEASURED_BITRATE), now);
          return;
        }
        streamSwaps += 1;
        if (streamSwaps % SWAP_FAILURE_INTERVAL === 0) {
          adaptive.swapFailed(now);
          return;
        }
        adaptive.startStream(streamAt(now, action.cap));
      };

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
            : Math.min(CACHE_TARGET, 20 + (second % 11));

        handleAction(
          adaptive.tick({
            now,
            position: second,
            duration: SECONDS,
            cacheSeconds,
          }),
          now,
        );
        if (second % 5 === 0) {
          handleAction(adaptive.state(now, true, second % 200 < 10), now);
        }
      }
      if (actionCount === 0) {
        throw new Error("adaptive auto asked for nothing");
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
