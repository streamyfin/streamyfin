/** The phone's player as it stands, and the calls that reached it, in order. */
const mockPlayer = {
  state: "paused",
  position: 0,
  duration: 30,
  calls: [] as string[],
};

// Virtual: the package is installed from git without its built entry point,
// which Metro never needs and Jest cannot resolve.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    State: { Ended: "ended", Paused: "paused" },
    default: {
      getPlaybackState: async () => ({ state: mockPlayer.state }),
      getProgress: async () => ({
        position: mockPlayer.position,
        duration: mockPlayer.duration,
        buffered: 0,
      }),
      seekTo: async (position: number) => {
        mockPlayer.calls.push(`seekTo ${position}`);
      },
      play: async () => {
        mockPlayer.calls.push("play");
      },
    },
  }),
  { virtual: true },
);

import {
  nativeQueueEnded,
  noteNativeQueueRanOut,
  playNative,
} from "./nativePlay";

describe("playNative", () => {
  // Seen on an iPhone simulator and an Android emulator (06/12): Play after the
  // queue ran out showed the track playing, and nothing played (D-M9).
  test.each([
    [
      "at the end of a queue that ran out plays its last track from the start",
      "ended",
      30,
      ["seekTo 0", "play"],
    ],
    // iOS sets no state on a seek, so it can stay ended there.
    [
      "after a seek away from that end plays on from there",
      "ended",
      23,
      ["play"],
    ],
    [
      "on a track paused just before its end plays on",
      "paused",
      29.5,
      ["play"],
    ],
  ])("Play %s", async (_, state, position, calls) => {
    Object.assign(mockPlayer, { state, position, calls: [] });

    const played = await playNative();

    expect(mockPlayer.calls).toEqual(calls);
    expect(played).toBe(calls.length === 2 ? "restarted" : "resumed");
  });
});

describe("nativeQueueEnded", () => {
  // iOS can say paused at 89.894 s of 90 s once its queue ran out (iPhone, 08/12): Previous and a jump play there. A
  // pause with no end of the queue, or one that played again since, is a pause.
  test.each([
    ["ended", false, true],
    ["paused", true, true],
    ["paused", false, false],
  ])(
    "a %s player with the end noted %s reads as ended: %s",
    async (state, ranOut, ended) => {
      Object.assign(mockPlayer, { state });
      noteNativeQueueRanOut(ranOut);

      await expect(nativeQueueEnded()).resolves.toBe(ended);
      noteNativeQueueRanOut(false);
    },
  );
});
