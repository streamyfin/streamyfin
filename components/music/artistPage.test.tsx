// Expo Router treats files under app/ as routes, so the artist page is tested here.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ComponentType, ReactNode } from "react";
import { userAtom } from "@/utils/atoms/api";

const mockShuffle = jest.fn();
const mockUseMusicPlayQueue = jest.fn();
const mockUseCoverPage = jest.fn();
let mockArtist: BaseItemDto;
let mockAlbums: BaseItemDto[] = [];
let mockTopTracks: BaseItemDto[] = [];

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ artistId: "mira" }),
  useNavigation: () => ({ setOptions: jest.fn() }),
}));
jest.mock("@/hooks/useMusicPlayQueue", () => ({
  useMusicPlayQueue: (source: unknown) => {
    mockUseMusicPlayQueue(source);
    return { shuffle: mockShuffle, isStarting: false };
  },
}));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data:
      queryKey[0] === "music-artist"
        ? mockArtist
        : queryKey[0] === "music-artist-top-tracks"
          ? mockTopTracks
          : mockAlbums,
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
jest.mock("@/hooks/useHeaderHasButtons", () => ({
  useHeaderHasButtons: () => false,
}));
jest.mock("@/hooks/useCoverPage", () => ({
  useCoverPage: (item: BaseItemDto, cover: BaseItemDto) => {
    mockUseCoverPage(item, cover);
    return {
      headerOptions: {},
      listProps: {},
      topProps: {
        name: item.Name,
        imageUrl: null,
        color: null,
        artworkSize: 200,
        paddingTop: 0,
        onLayout: () => {},
      },
    };
  },
}));
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));
jest.mock("@/components/common/HorizontalScroll", () => ({
  HorizontalScroll: () => null,
}));
jest.mock("@/components/music/ArtworkImage", () => ({
  ArtworkImage: () => null,
}));
jest.mock("@/components/music/CoverGradient", () => ({
  CoverGradient: () => null,
}));
jest.mock("@/components/music/MusicAlbumCard", () => ({
  MusicAlbumCard: () => null,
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

beforeEach(async () => {
  jest.clearAllMocks();
  mockArtist = { Id: "mira", Name: "Mira Sol" };
  mockAlbums = [];
  mockTopTracks = [];
  await act(async () => getDefaultStore().set(userAtom, { Id: "user" }));
});

const showArtist = () => {
  const Artist: ComponentType =
    require("@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/music/artist/[artistId]").default;
  return render(<Artist />);
};

test.each<[string, BaseItemDto[]]>([
  ["beside the top songs", [{ Id: "song", Type: "Audio" }]],
  ["of an artist never played before", []],
])("Shuffle plays the artist's songs, %s", async (_, topTracks) => {
  mockTopTracks = topTracks;
  await showArtist();

  await fireEvent.press(screen.getByRole("button", { name: "music.shuffle" }));

  expect(mockUseMusicPlayQueue).toHaveBeenLastCalledWith({
    userId: "user",
    artistId: "mira",
  });
  expect(mockShuffle).toHaveBeenCalledTimes(1);
  expect(
    screen.queryAllByRole("button", { name: "music.play_top_tracks" }),
  ).toHaveLength(topTracks.length);
});

const bare: BaseItemDto = { Id: "bare", Type: "MusicAlbum" };
const newest: BaseItemDto = {
  Id: "newest",
  Type: "MusicAlbum",
  ImageTags: { Primary: "cover" },
};

test("the page takes its color from the artist's own picture", async () => {
  mockArtist = { ...mockArtist, ImageTags: { Primary: "portrait" } };
  mockAlbums = [newest];
  await showArtist();
  expect(mockUseCoverPage).toHaveBeenLastCalledWith(mockArtist, mockArtist);
});

test("an artist without a picture gets the newest cover there is", async () => {
  mockAlbums = [bare, newest];
  await showArtist();
  expect(mockUseCoverPage).toHaveBeenLastCalledWith(mockArtist, newest);
});
