import type {
  BaseItemDto,
  SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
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
const mockNowPlaying: { item: BaseItemDto; session: SessionInfoDto } = {
  item: {},
  session: {},
};
jest.mock("@/hooks/useSessions", () => ({
  useSessions: () => ({
    sessions: [
      {
        Id: "session-1",
        NowPlayingItem: mockNowPlaying.item,
        ...mockNowPlaying.session,
      },
    ],
    isLoading: false,
  }),
}));
// Opening the remote is utils/remotePlayer/openRemoteOnDevice.test.ts; here, which card asks for it.
const mockOpenRemote = jest.fn();
jest.mock("@/hooks/useOpenRemoteOnDevice", () => ({
  useOpenRemoteOnDevice: () => mockOpenRemote,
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

describe("a tap on a session", () => {
  beforeEach(() => {
    mockNowPlaying.item = { Id: "film", Type: "Movie", Name: "The Film" };
  });
  const tap = async (session: SessionInfoDto) => {
    mockNowPlaying.session = session;
    await render(<SessionsPage />);
    await fireEvent.press(screen.getByText("The Film"));
  };

  test("opens the remote on a device this user may control", async () => {
    await tap({
      UserId: "user-1",
      DeviceId: "tablet",
      DeviceName: "Kitchen Tablet",
      SupportsRemoteControl: true,
    });
    expect(mockOpenRemote).toHaveBeenCalledWith("tablet", "Kitchen Tablet");
  });

  test.each<[string, SessionInfoDto]>([
    ["someone else's", { UserId: "user-2" }],
    ["this phone's own", { DeviceId: "device-1" }],
    ["one that takes no commands", { SupportsRemoteControl: false }],
  ])("does nothing on %s", async (_name, session) => {
    await tap({
      UserId: "user-1",
      DeviceId: "tablet",
      SupportsRemoteControl: true,
      ...session,
    });
    expect(mockOpenRemote).not.toHaveBeenCalled();
  });
});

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
  mockNowPlaying.session = {
    PlayState: { AudioStreamIndex: 1, SubtitleStreamIndex: 2 },
  };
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
