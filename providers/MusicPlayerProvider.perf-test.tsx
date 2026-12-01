import { act } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import { MusicPlaybackEngine } from "@/components/music/MusicPlaybackEngine";
import { MusicPlayerProvider } from "@/providers/MusicPlayerProvider";
import { makeItems } from "@/test-utils/baseItems";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { resetTrackPlayerPosition } from "@/test-utils/trackPlayer";
import { storage } from "@/utils/mmkv";

jest.mock(
  "react-native-track-player",
  () => jest.requireActual("@/test-utils/trackPlayer").pollingTrackPlayerModule,
  { virtual: true },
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
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

const SECONDS = 5;
const sampleTracks = makeItems(20, "Track", "Audio");

const MusicTree = () => (
  <MusicPlayerProvider>
    <MusicPlaybackEngine />
  </MusicPlayerProvider>
);

const resetWithoutQueue = () => {
  resetPerfRunState();
  resetTrackPlayerPosition();
};

const resetWithSeededQueue = () => {
  resetPerfRunState();
  resetTrackPlayerPosition();
  storage.set("music_player_queue_owner", ":user-1");
  storage.set("music_player_queue", JSON.stringify(sampleTracks));
  storage.set("music_player_queue_index", "0");
  storage.set("music_player_progress", "0");
};

// The scenario runs several seconds of fake time so that a poll shows up as
// commits.
const idle = async () => {
  for (let second = 0; second < SECONDS; second++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
  }
};

describe("MusicPlayerProvider Performance", () => {
  // Nothing has been played, so the native player must not be set up and the
  // engine must not poll it: the commit count must not grow with time.
  test("mounting with no saved queue stays idle", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<MusicTree />, {
      wrapper: Wrapper,
      beforeEach: resetWithoutQueue,
      scenario: idle,
    });
  });

  // A restored queue reattaches to the native player, so the engine polls it
  // once the player is ready.
  test("mounting with a saved queue reattaches the player and polls it", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<MusicTree />, {
      wrapper: Wrapper,
      beforeEach: resetWithSeededQueue,
      scenario: idle,
    });
  });
});
