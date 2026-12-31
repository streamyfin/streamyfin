import { act } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import {
  MusicPlayerProvider,
  useMusicPlayer,
} from "@/providers/MusicPlayerProvider";
import { audioSession } from "@/services/audio/AudioSession";
import {
  type AudioDoubleState,
  emitPlaying,
  emitProgress,
} from "@/test-utils/audioEngine";
import { makeItems } from "@/test-utils/baseItems";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// The phone's audio engine is native: the double records what it is told and
// lets the scenario play the engine's events. Built in the factory: the app's
// one session asks for it as it loads, before this file's own lines run.
jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => {
  const engine = jest.requireActual("@/test-utils/audioEngine");
  const state = engine.createAudioDoubleState();
  return {
    __esModule: true,
    AudioNative: engine.audioDoubleModule(() => state),
    mockAudio: state,
  };
});
const { mockAudio } = jest.requireMock(
  "@/modules/mpv-player/src/audio/AudioModule",
) as { mockAudio: AudioDoubleState };
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock("@/providers/NativePlayerProvider", () => {
  const closePictureInPicture = async () => {};
  return { useNativePlayer: () => ({ closePictureInPicture }) };
});
jest.mock(
  "@/providers/AudioStorage",
  () => jest.requireActual("@/test-utils/music").audioStorageModule,
);
jest.mock(
  "@/providers/WebSocketProvider",
  () => jest.requireActual("@/test-utils/music").webSocketContextModule,
);
jest.mock(
  "@/utils/jellyfin/audio/getAudioStreamUrl",
  () => jest.requireActual("@/test-utils/music").audioStreamUrlModule,
);
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

const SECONDS = 5;
const sampleTracks = makeItems(20, "Track", "Audio");

let player: ReturnType<typeof useMusicPlayer> | undefined;

/** Hands the scenario the provider's controls, as the screens' buttons do. */
const ControlsCapture = () => {
  player = useMusicPlayer();
  return null;
};

const MusicTree = () => (
  <MusicPlayerProvider>
    <ControlsCapture />
  </MusicPlayerProvider>
);

// The session outlives a render: each run starts from a stopped one.
const resetRun = async () => {
  resetPerfRunState();
  await audioSession.stop();
  // The session's output keeps its listeners for the life of the app.
  mockAudio.calls.length = 0;
};

const flush = async (ms = 50) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

describe("MusicPlayerProvider Performance", () => {
  // Nothing plays, so nothing ticks: the commit count must not grow with time.
  test("mounting with nothing playing stays idle", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<MusicTree />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        for (let second = 0; second < SECONDS; second++) await flush(1000);
      },
    });
  });

  // Each second of playback is one engine progress event: one commit each.
  test("a queue that plays for a few seconds", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<MusicTree />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await act(async () => player?.playQueue(sampleTracks, 0));
        await flush();
        await act(async () => emitPlaying(mockAudio));
        for (let second = 1; second <= SECONDS; second++) {
          await act(async () => emitProgress(mockAudio, second));
        }
      },
    });
  });
});
