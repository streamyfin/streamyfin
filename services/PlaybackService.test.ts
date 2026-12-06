type Listener = (event: { position: number }) => unknown;

const mockListeners: Record<string, Listener> = {};
const mockSeekTo = jest.fn(async (_position: number) => {});

// Virtual: the package is installed from git without its built entry point,
// which Metro never needs and Jest cannot resolve.
jest.mock(
  "react-native-track-player",
  () => ({
    __esModule: true,
    default: {
      seekTo: (position: number) => mockSeekTo(position),
      addEventListener: (event: string, listener: Listener) => {
        mockListeners[event] = listener;
        return { remove: () => {} };
      },
    },
    Event: { RemoteSeek: "remote-seek" },
    State: { Playing: "playing" },
  }),
  { virtual: true },
);

import { setAudiobookRemoteHandlers } from "@/services/AudiobookPlayback";
import { type AudioOwner, claimAudioOwner } from "@/services/audioOwner";
import { PlaybackService } from "@/services/PlaybackService";

beforeEach(() => mockSeekTo.mockClear());

// Reported on #2532 (D14): dragging the lock screen's bar went straight to
// the native player, past the book's chapter end and its sleep timer.
test.each<[AudioOwner, number[], number[]]>([
  ["audiobook", [900], []],
  ["music", [], [900]],
])(
  "a lock screen seek while %s plays",
  async (owner, bookSeeks, nativeSeeks) => {
    const seek = jest.fn();
    setAudiobookRemoteHandlers({
      jump: jest.fn(),
      nextChapter: jest.fn(),
      previousChapter: jest.fn(),
      seek,
    });
    claimAudioOwner(owner);
    await PlaybackService();

    mockListeners["remote-seek"]({ position: 900 });

    expect(seek.mock.calls.flat()).toEqual(bookSeeks);
    expect(mockSeekTo.mock.calls.flat()).toEqual(nativeSeeks);
  },
);
