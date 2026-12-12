import { render, screen } from "@testing-library/react-native";
import { bookFromParts } from "@/utils/audiobooks/books";
import { MiniPlayerBar } from "./MiniPlayerBar";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-gesture-handler",
  () => jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
);

jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(
      jest.requireActual("@/test-utils/jellyfinApi").makeApi(),
    ),
);

const mockPlayers = {
  music: { currentTrack: null as unknown, isPlaying: false, isLoading: false },
  book: null as unknown,
};

jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({
    ...mockPlayers.music,
    next: jest.fn(),
    stop: jest.fn(),
    togglePlayPause: jest.fn(),
  }),
}));
jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({
    book: mockPlayers.book,
    chapters: [],
    isLoading: false,
    isPlaying: false,
    skipBackward: jest.fn(),
    stop: jest.fn(),
    togglePlayPause: jest.fn(),
  }),
  useAudiobookProgress: () => ({ chapterIndex: -1, position: 0, duration: 0 }),
}));

// Reported on #2532 by CodeRabbit: the bar's second button had no name, so a
// screen reader could not tell it rewinds a book or skips a song.
describe("the mini player's second button", () => {
  beforeEach(() => {
    mockPlayers.music.currentTrack = null;
    mockPlayers.book = null;
  });

  test("rewinds a book, and says so", async () => {
    mockPlayers.book = bookFromParts([
      { Id: "p1", Name: "p1", Type: "AudioBook", ServerId: "s", ParentId: "f" },
    ]);
    await render(<MiniPlayerBar />);

    expect(
      screen.getByRole("button", { name: "audiobooks.skip_back_seconds" }),
    ).toBeTruthy();
  });

  test("skips a song, and says so", async () => {
    mockPlayers.music.currentTrack = { Id: "t1", Name: "Song" };
    await render(<MiniPlayerBar />);

    expect(
      screen.getByRole("button", { name: "music.next_track" }),
    ).toBeTruthy();
  });
});

// Reported by the Android bench of #2532 (A2): the bar's play button had no
// name, so a screen reader read out the glyph of its icon.
test.each([
  [
    "a book",
    () => {
      mockPlayers.book = bookFromParts([
        {
          Id: "p1",
          Name: "p1",
          Type: "AudioBook",
          ServerId: "s",
          ParentId: "f",
        },
      ]);
    },
    "audiobooks.play",
  ],
  [
    "a song",
    () => {
      mockPlayers.book = null;
      mockPlayers.music.currentTrack = { Id: "t1", Name: "Song" };
    },
    "music.play",
  ],
])("the play button of %s says so", async (_label, load, name) => {
  load();
  await render(<MiniPlayerBar />);

  expect(screen.getByRole("button", { name })).toBeTruthy();
});
