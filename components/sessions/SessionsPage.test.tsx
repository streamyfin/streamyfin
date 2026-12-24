import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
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
const mockNowPlaying: { item: BaseItemDto } = { item: {} };
jest.mock("@/hooks/useSessions", () => ({
  useSessions: () => ({
    sessions: [{ Id: "session-1", NowPlayingItem: mockNowPlaying.item }],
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
