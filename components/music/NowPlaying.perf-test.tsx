// Perf spec for app/(auth)/now-playing.tsx. It lives here rather than next
// to the screen because Expo Router turns every file under app/ into a
// route, the same as the unit spec for the live TV guide page.
import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import NowPlayingScreen from "@/app/(auth)/now-playing";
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
import { createCastDoubleState } from "@/test-utils/cast";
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
// A drag needs gestures and layout Jest does not have; the double keeps what
// the queue observes of drax.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// Native surfaces the screen draws controls over: the slider track and the
// device volume.
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
jest.mock("@/modules/system-volume", () => ({
  isSystemVolumeAvailable: () => false,
  getSystemVolumeAsync: async () => 0.5,
  addSystemVolumeListener: () => ({ remove: () => {} }),
  hideSystemVolumeIndicator: () => () => {},
  setSystemVolume: async () => {},
}));
// The cast module is native; the double reports an idle, disconnected cast
// stack so playback stays local and the native cast button never draws.
const mockCastState = createCastDoubleState();
mockCastState.available = false;
mockCastState.castState = "notConnected";
mockCastState.session = null;
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: jest
    .requireActual("@/test-utils/cast")
    .castDoubleModule(() => mockCastState),
}));
// The output button asks whether a SyncPlay group is on; the real provider
// loads the native player module.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false }),
}));
// The sleep timer's menu presents through the app's modal host.
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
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
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

const TRACK_COUNT = 100;
const queue = makeItems(TRACK_COUNT, "Track", "Audio").map((track, index) => ({
  ...track,
  AlbumId: `album-${index % 10}`,
}));

let player: ReturnType<typeof useMusicPlayer> | undefined;

/** Hands the scenario the provider's controls, as the screen's buttons do. */
const ControlsCapture = () => {
  player = useMusicPlayer();
  return null;
};

const Screen = () => (
  <MusicPlayerProvider>
    <NowPlayingScreen />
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

describe("Now Playing Performance", () => {
  test("a 100-track queue under progress ticks, track advances, and the queue view", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<Screen />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await act(async () => player?.playQueue(queue, 0));
        await flush();
        if (!player?.currentTrack) throw new Error("the queue did not start");

        // A few seconds of playback: each engine tick re-renders the time
        // labels and writes the slider's shared values.
        await act(async () => emitPlaying(mockAudio));
        for (let second = 1; second <= 15; second++) {
          await act(async () => emitProgress(mockAudio, second));
        }

        // Jump around the queue: each jump loads the track and rebuilds the
        // rows' past/current styling.
        for (const index of [12, 47, 88]) {
          await act(async () => player?.jumpToIndex(index));
          await flush(100);
          await act(async () => emitPlaying(mockAudio));
        }

        // The queue view lays out the list behind the player, windowed by
        // the FlashList.
        await act(async () => {
          await fireEvent.press(screen.getByText(`Queue (${TRACK_COUNT})`));
        });
        await screen.findByText("Track 10");

        // A press on a row jumps to that track: the row's title is inside
        // its touchable, and the press finds it.
        await act(async () => {
          await fireEvent.press(screen.getByText("Track 5"));
        });
        await flush(100);
      },
    });
  });
});
