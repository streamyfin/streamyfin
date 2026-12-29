import type {
  BaseItemDto,
  PlayerStateInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import SessionsPage from "@/app/(auth)/(tabs)/(more)/sessions/index";

// The screen's spec lives here: Expo Router turns every file under app/ into a
// route.

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@shopify/flash-list", () => ({
  FlashList: jest.requireActual("react-native").FlatList,
}));
const mockNowPlaying: { item: BaseItemDto; playState?: PlayerStateInfo } = {
  item: {},
};
jest.mock("@/hooks/useSessions", () => ({
  useSessions: () => ({
    sessions: [
      {
        Id: "session-1",
        NowPlayingItem: mockNowPlaying.item,
        PlayState: mockNowPlaying.playState,
      },
    ],
    isLoading: false,
  }),
}));

// An episode of a "Season Unknown" read "Sundefined:E1100 - Example Show".
test.each([
  ["both numbers", 1, 2, "S1:E2 - Example Show"],
  ["a special", 0, 2, "S0:E2 - Example Show"],
  ["no season", undefined, 1100, "E1100 - Example Show"],
  ["a null season", null, 1100, "E1100 - Example Show"],
  ["no episode", 1, undefined, "Example Show"],
  ["neither", undefined, undefined, "Example Show"],
])(
  "a session names the episode it plays, with %s",
  async (_name, ParentIndexNumber, IndexNumber, expected) => {
    mockNowPlaying.item = {
      Id: "episode-1",
      Type: "Episode",
      Name: "The Episode",
      SeriesName: "Example Show",
      ParentIndexNumber,
      IndexNumber,
    };

    await render(<SessionsPage />);

    expect(screen.getByText(expected)).toBeOnTheScreen();
  },
);

// Two items often play the same stream indexes, so the indexes alone do not
// tell that the session moved on.
test("a session that moves to another item shows that item's tracks", async () => {
  const playing = (Id: string, audio: string, subtitle: string) => ({
    Id,
    MediaStreams: [
      { Type: "Video" as const },
      { Type: "Audio" as const, Language: audio },
      { Type: "Subtitle" as const, Language: subtitle },
    ],
  });
  mockNowPlaying.playState = { AudioStreamIndex: 1, SubtitleStreamIndex: 2 };
  mockNowPlaying.item = playing("movie-1", "eng", "fre");
  const { rerender } = await render(<SessionsPage />);
  expect(screen.getByText("eng")).toBeOnTheScreen();
  expect(screen.getByText("fre")).toBeOnTheScreen();

  mockNowPlaying.item = playing("movie-2", "jpn", "ger");
  await rerender(<SessionsPage />);

  expect(screen.queryByText("eng")).toBeNull();
  expect(screen.getByText("jpn")).toBeOnTheScreen();
  expect(screen.queryByText("fre")).toBeNull();
  expect(screen.getByText("ger")).toBeOnTheScreen();
});
