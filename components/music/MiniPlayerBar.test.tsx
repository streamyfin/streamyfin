import { render, screen } from "@testing-library/react-native";
import { loadBook, loadTrack, resetPlayers } from "@/test-utils/miniPlayer";
import { MiniPlayerBar } from "./MiniPlayerBar";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);

jest.mock(
  "@/providers/JellyfinProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").jellyfinModule,
);
jest.mock(
  "@/providers/MusicPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").musicPlayerModule,
);
jest.mock(
  "@/providers/AudiobookPlayerProvider",
  () => jest.requireActual("@/test-utils/miniPlayer").audiobookPlayerModule,
);
jest.mock(
  "@/services/audio/AudioSession",
  () => jest.requireActual("@/test-utils/miniPlayer").audioSessionModule,
);
jest.mock(
  "@/modules/mpv-player/src/cast",
  () => jest.requireActual("@/test-utils/miniPlayer").castModule,
);

beforeEach(resetPlayers);

// Reported on #2532 by CodeRabbit: the bar's second button had no name, so a
// screen reader could not tell it rewinds a book or skips a song.
describe("the mini player's second button", () => {
  test("rewinds a book, and says so", async () => {
    loadBook();
    await render(<MiniPlayerBar />);

    expect(
      screen.getByRole("button", { name: "audiobooks.skip_back_seconds" }),
    ).toBeTruthy();
  });

  test("skips a song, and says so", async () => {
    loadTrack();
    await render(<MiniPlayerBar />);

    expect(
      screen.getByRole("button", { name: "music.next_track" }),
    ).toBeTruthy();
  });
});

// Reported by the Android bench of #2532 (A2): the bar's play button had no
// name, so a screen reader read out the glyph of its icon.
test.each([
  ["a book", loadBook, "audiobooks.play"],
  ["a song", loadTrack, "music.play"],
])("the play button of %s says so", async (_label, load, name) => {
  load();
  await render(<MiniPlayerBar />);

  expect(screen.getByRole("button", { name })).toBeTruthy();
});
