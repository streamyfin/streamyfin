// Expo Router treats files under app/ as routes, so the album page is tested here.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ComponentType, ReactNode } from "react";

const mockPush = jest.fn();
let mockAlbum: BaseItemDto;

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ albumId: "album" }),
  useNavigation: () => ({ setOptions: jest.fn() }),
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "music-album" ? mockAlbum : [],
    isLoading: false,
  }),
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: ({ ListHeaderComponent }: { ListHeaderComponent: ReactNode }) =>
    ListHeaderComponent,
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/utils/atoms/api"),
);
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({ playQueue: jest.fn() }),
}));
jest.mock("@/providers/AudioStorage", () => ({
  audioStorageEvents: { on: () => {}, off: () => {} },
}));
jest.mock("@/hooks/useHeaderHasButtons", () => ({
  useHeaderHasButtons: () => false,
}));
jest.mock("@/hooks/useCoverPage", () => ({
  useCoverPage: (album: BaseItemDto) => ({
    headerOptions: {},
    listProps: {},
    topProps: {
      name: album.Name,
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
  const Album: ComponentType =
    require("@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/music/album/[albumId]").default;
  return render(<Album />);
};

beforeEach(() => mockPush.mockClear());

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
