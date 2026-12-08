type Listener = (event?: unknown) => unknown;

/** The phone's player at the end of its queue, the calls that reached it, and its listeners. */
const mockPlayer = {
  state: "ended",
  position: 30,
  calls: [] as string[],
  listeners: {} as Record<string, Listener>,
};

// Virtual: the package is installed from git without its built entry point,
// which Metro never needs and Jest cannot resolve.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    State: { Ended: "ended" },
    Event: { RemotePlay: "remote-play" },
    default: {
      addEventListener: (event: string, listener: Listener) => {
        mockPlayer.listeners[event] = listener;
        return { remove: () => {} };
      },
      getPlaybackState: async () => ({ state: mockPlayer.state }),
      getProgress: async () => ({
        position: mockPlayer.position,
        duration: 30,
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

import { PlaybackService } from "./PlaybackService";

// The lock screen's and the notification's Play reach the player here, not
// through the app: after the queue ran out it played nothing either (D-M9).
test("Play from the lock screen after the queue ran out plays the last track from its start", async () => {
  await PlaybackService();

  await mockPlayer.listeners["remote-play"]?.();

  expect(mockPlayer.calls).toEqual(["seekTo 0", "play"]);
});
