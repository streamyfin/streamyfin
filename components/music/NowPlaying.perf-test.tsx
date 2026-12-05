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
import { makeItems } from "@/test-utils/baseItems";
import { createCastDoubleState } from "@/test-utils/cast";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { storage } from "@/utils/mmkv";

jest.mock(
  "react-native-track-player",
  () => jest.requireActual("@/test-utils/trackPlayer").pollingTrackPlayerModule,
  { virtual: true },
);
// A drag needs gestures and layout Jest does not have; the double keeps what
// the queue observes of drax.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// Native surfaces the screen draws controls over: the slider track, the
// AirPlay route picker, and the device volume.
jest.mock(
  "react-native-awesome-slider",
  () => jest.requireActual("@/test-utils/playerControlsNative").sliderModule,
);
jest.mock("@douglowder/expo-av-route-picker-view", () => ({
  ExpoAvRoutePickerView: () => null,
}));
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

const seedQueue = () => {
  resetPerfRunState();
  storage.set("music_player_queue_owner", ":user-1");
  storage.set("music_player_queue", JSON.stringify(queue));
  storage.set("music_player_queue_index", "0");
  storage.set("music_player_progress", "0");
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
      beforeEach: seedQueue,
      scenario: async () => {
        // The stored queue restores asynchronously through the engine.
        await flush(500);
        if (!player?.currentTrack) throw new Error("queue did not restore");

        // A few seconds of playback: each tick re-renders the time labels
        // and writes the slider's shared values.
        await act(async () => {
          player?.setIsPlaying(true);
        });
        for (let second = 1; second <= 15; second++) {
          await act(async () => {
            player?.setProgress(second);
          });
        }

        // Jump around the queue: each advance loads the track and rebuilds
        // the rows' past/current styling.
        for (const index of [12, 47, 88]) {
          await act(async () => {
            await player?.jumpToIndex(index);
          });
          await flush(100);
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
