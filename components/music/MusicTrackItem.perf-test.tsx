import { act, screen } from "@testing-library/react-native";
import { View } from "react-native";
import { measureRenders } from "reassure";
import { MiniPlayerBar } from "@/components/music/MiniPlayerBar";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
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

jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);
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
// No book in the player, so the mini player shows the music being measured.
jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({ book: null, chapters: [] }),
  useAudiobookProgress: () => ({ position: 0, duration: 0, chapterIndex: -1 }),
}));
// The video player is native; the bar only takes this from it. One function for
// every render, as the provider's: a new one each time would redraw the bar.
jest.mock("@/providers/NativePlayerProvider", () => {
  const closePictureInPicture = async () => {};
  return { useNativePlayer: () => ({ closePictureInPicture }) };
});
// The bar's tint is read from the artwork by a native module.
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({
    platform: "ios",
    background: "#123456",
    primary: "#3366CC",
    secondary: "#654321",
    detail: "#765432",
  }),
}));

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
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

const TRACK_COUNT = 50;
const sampleTracks = makeItems(TRACK_COUNT, "Track", "Audio");

let player: ReturnType<typeof useMusicPlayer> | undefined;

/** Hands the scenario the provider's controls, as the screens' buttons do. */
const ControlsCapture = () => {
  player = useMusicPlayer();
  return null;
};

const PlayerTree = () => {
  return (
    <MusicPlayerProvider>
      <ControlsCapture />
      <MiniPlayerBar />
      <View>
        {sampleTracks.map((item, index) => (
          <MusicTrackItem
            key={item.Id}
            track={item}
            index={index}
            queue={sampleTracks}
          />
        ))}
      </View>
    </MusicPlayerProvider>
  );
};

// The session outlives a render: each run starts from a stopped one.
const resetRun = async () => {
  resetPerfRunState();
  await audioSession.stop();
  // The session's output keeps its listeners for the life of the app.
  mockAudio.calls.length = 0;
};

describe("MusicPlayer Performance", () => {
  test("playback progress updates re-render music track rows", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<PlayerTree />, {
      wrapper: Wrapper,
      beforeEach: resetRun,
      scenario: async () => {
        await act(async () => player?.playQueue(sampleTracks, 0));
        // Its row and the bar, which must be there to be measured.
        expect(await screen.findAllByText("Track 0")).toHaveLength(2);
        await act(async () => emitPlaying(mockAudio));
        for (let i = 1; i <= 30; i++) {
          await act(async () => emitProgress(mockAudio, i));
        }
      },
    });
  });
});
