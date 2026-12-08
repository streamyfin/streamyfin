import { act, screen } from "@testing-library/react-native";
import { useEffect } from "react";
import { View } from "react-native";
import { measureRenders } from "reassure";
import { MiniPlayerBar } from "@/components/music/MiniPlayerBar";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import {
  MusicPlayerProvider,
  useMusicPlayer,
} from "@/providers/MusicPlayerProvider";
import { makeItems } from "@/test-utils/baseItems";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { storage } from "@/utils/mmkv";

jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);
jest.mock(
  "react-native-track-player",
  () => jest.requireActual("@/test-utils/trackPlayer").trackPlayerModule,
  { virtual: true },
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
// No book in the player, so the mini player shows the music being measured.
jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({ book: null, chapters: [] }),
  useAudiobookProgress: () => ({ position: 0, duration: 0, chapterIndex: -1 }),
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

let capturedSetProgress: ((progress: number) => void) | undefined;

const TestDriver = () => {
  const { currentTrack, setProgress, setIsPlaying } = useMusicPlayer();
  capturedSetProgress = setProgress;

  // The provider's queue restore sets isPlaying back to false, so play only
  // once the restored track is in.
  useEffect(() => {
    if (currentTrack) setIsPlaying(true);
  }, [currentTrack, setIsPlaying]);

  return null;
};

const PlayerTree = () => {
  return (
    <MusicPlayerProvider>
      <TestDriver />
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

const seedStorage = () => {
  resetPerfRunState();
  storage.set("music_player_queue_owner", ":user-1");
  storage.set("music_player_queue", JSON.stringify(sampleTracks));
  storage.set("music_player_queue_index", "0");
  storage.set("music_player_progress", "0");
};

describe("MusicPlayer Performance", () => {
  test("playback progress updates re-render music track rows", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<PlayerTree />, {
      wrapper: Wrapper,
      beforeEach: seedStorage,
      scenario: async () => {
        await screen.findAllByText("Track 0");
        for (let i = 1; i <= 30; i++) {
          await act(async () => {
            capturedSetProgress?.(i);
          });
        }
      },
    });
  });
});
