// Expo Router treats files under app/ as routes, so the album page is tested here.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ComponentType, ReactNode } from "react";
import type { SongDownload } from "@/providers/AudioStorage/types";

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockAlbum: BaseItemDto | undefined;
let mockParams: { offline?: string } = {};
let mockDownloads: SongDownload[] = [];

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ albumId: "album", ...mockParams }),
  useNavigation: () => ({ setOptions: jest.fn() }),
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush, back: mockBack }),
}));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "music-album" ? mockAlbum : [],
    isLoading: false,
  }),
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: ({
    data,
    ListHeaderComponent,
  }: {
    data: BaseItemDto[];
    ListHeaderComponent: ReactNode;
  }) => {
    const { Text } = jest.requireActual("react-native");
    return (
      <>
        {ListHeaderComponent}
        {data.map(({ Id, Name }) => (
          <Text key={Id}>{Name}</Text>
        ))}
      </>
    );
  },
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/utils/atoms/api"),
);
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({ playQueue: jest.fn() }),
}));
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => {}, off: () => {} },
  getAudioStorageRevision: () => 0,
  getSongDownloads: () => mockDownloads,
  isPermanentDownloading: () => false,
  isPermanentlyDownloaded: () => false,
}));
jest.mock("@/hooks/useHeaderHasButtons", () => ({
  useHeaderHasButtons: () => false,
}));
jest.mock("@/hooks/useCoverPage", () => ({
  useCoverPage: (album: BaseItemDto | undefined) => ({
    headerOptions: {},
    listProps: {},
    topProps: {
      name: album?.Name,
      imageUrl: null,
      color: null,
      artworkSize: 200,
      paddingTop: 0,
      onLayout: () => {},
    },
  }),
}));
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));
jest.mock("@/components/music/ArtworkImage", () => ({
  ArtworkImage: () => null,
}));
jest.mock("@/components/music/CoverGradient", () => ({
  CoverGradient: () => null,
}));
jest.mock("@/components/music/MusicTrackItem", () => ({
  MusicTrackItem: () => null,
}));
jest.mock("@/components/music/TrackOptionsSheet", () => ({
  TrackOptionsSheet: () => null,
}));
jest.mock("@/components/music/PlaylistPickerSheet", () => ({
  PlaylistPickerSheet: () => null,
}));
jest.mock("@/components/music/CreatePlaylistModal", () => ({
  CreatePlaylistModal: () => null,
}));

const showAlbum = (album: BaseItemDto) => {
  mockAlbum = { Id: "album", Name: "Golden Hour", ...album };
  return showPage();
};
const showPage = () => {
  const Album: ComponentType =
    require("@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/music/album/[albumId]").default;
  return render(<Album />);
};

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockDownloads = [];
});

test.each<[string, BaseItemDto]>([
  [
    "the album artist, not who else plays on it",
    {
      AlbumArtist: "Mira Sol",
      AlbumArtists: [{ Id: "mira", Name: "Mira Sol" }],
      ArtistItems: [{ Id: "guest", Name: "Guest" }],
    },
  ],
  [
    "the artist of an album without an album artist",
    {
      Artists: ["Mira Sol"],
      ArtistItems: [{ Id: "mira", Name: "Mira Sol" }],
    },
  ],
])("the name under the title opens %s", async (_, album) => {
  await showAlbum(album);
  await fireEvent.press(screen.getByRole("button", { name: "Mira Sol" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/music/artist/[artistId]",
    params: { artistId: "mira" },
  });
});

test("an artist the server has no page for is only text", async () => {
  await showAlbum({ AlbumArtist: "Mira Sol", AlbumArtists: [] });
  expect(screen.getByText("Mira Sol")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Mira Sol" })).toBeNull();
});

describe("opened from the downloads", () => {
  const song = (Id: string, IndexNumber: number): SongDownload => ({
    song: {
      Id,
      Name: `Song ${Id}`,
      IndexNumber,
      AlbumId: "album",
      Album: "Golden Hour",
    },
    isDownloading: false,
    size: 1,
    storedAt: 1,
  });
  beforeEach(() => {
    // No server to ask.
    mockAlbum = undefined;
    mockParams = { offline: "true" };
  });

  test("the album is its downloaded songs, in its order", async () => {
    mockDownloads = [song("b", 2), song("a", 1)];
    await showPage();
    expect(screen.getByText("Golden Hour")).toBeOnTheScreen();
    expect(
      screen.getAllByText(/^Song /).map((node) => node.props.children),
    ).toEqual(["Song a", "Song b"]);
    expect(
      screen.queryByRole("button", { name: /track_options.download/ }),
    ).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
  });

  test("the page closes once its last song is deleted", async () => {
    await showPage();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
