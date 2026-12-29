// Spec for the letters beside the Music tabs that load page by page. It lives
// here because Expo Router turns every file under app/ into a route.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  dehydrate,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import AlbumsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/albums";
import ArtistsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/artists";
import PlaylistsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/playlists";
import SongsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/songs";
import { MUSIC_PLAYLISTS_VIEW_KEY } from "@/constants/Music";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { ALPHABET } from "@/utils/jellyfin/alphabetJump";
import { storage } from "@/utils/mmkv";
import type { PlaylistSort } from "@/utils/music/playlistSort";
import { queryDehydrateOptions } from "@/utils/queryPersistence";
import { MusicFolderContents } from "./MusicFolderContents";

/** iOS draws the lists under the header, which is where their top is then. */
const HEADER_HEIGHT = 100;

const mockPlayTrack = jest.fn<void, [BaseItemDto, BaseItemDto[]]>();
const mockScrollToOffset = jest.fn();
const mockScrollToIndex = jest.fn();
let mockServerVersion: string | undefined;

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => mockServerVersion,
}));
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({
    playTrack: mockPlayTrack,
    claimPlay: () => () => true,
  }),
}));
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: true, serverConnected: true }),
}));
jest.mock("@/hooks/useMusicPlayQueue", () => ({
  useMusicPlayQueue: () => ({ isStarting: false }),
}));
const mockToastError = jest.fn();
jest.mock("sonner-native", () => ({
  toast: { error: (message: string) => mockToastError(message) },
}));
jest.mock("@/utils/log", () => ({ writeInfoLog: () => undefined }));
jest.mock("@/hooks/useSafeAreaInsets", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useAdjustedListBottomInset: () => 0,
}));
jest.mock("@/components/Loader", () => ({ Loader: () => null }));
jest.mock("@/components/common/HeaderButton", () => ({
  HeaderButton: () => null,
}));
jest.mock("@/components/common/HeaderIcon", () => ({ HeaderIcon: () => null }));
jest.mock("@/components/music/MusicLibraryContext", () => ({
  useMusicLibraryId: () => "library-1",
}));
jest.mock("@/components/music/CreatePlaylistModal", () => ({
  CreatePlaylistModal: () => null,
}));
jest.mock("@/components/music/PlaylistOptionsSheet", () => ({
  PlaylistOptionsSheet: () => null,
}));
let mockPickSort: (sort: PlaylistSort) => void;
jest.mock("@/components/music/PlaylistSortSheet", () => ({
  PlaylistSortSheet: (props: { onSortChange: typeof mockPickSort }) => {
    mockPickSort = props.onSortChange;
    return null;
  },
}));
jest.mock("@/components/music/TrackOptionsSheets", () => ({
  TrackOptionsSheets: () => null,
}));
jest.mock("@/components/music/MusicPlayAllHeader", () => ({
  MusicPlayAllHeader: () => null,
}));

const mockRow = (item: BaseItemDto, onPress?: () => void) => {
  const { Text } = jest.requireActual("react-native");
  return <Text onPress={onPress}>{item.Name}</Text>;
};
jest.mock("@/components/music/MusicArtistCard", () => ({
  MusicArtistCard: (props: { artist: BaseItemDto }) => mockRow(props.artist),
}));
jest.mock("@/components/music/MusicAlbumRowCard", () => ({
  MusicAlbumRowCard: (props: { album: BaseItemDto }) => mockRow(props.album),
}));
jest.mock("@/components/music/MusicPlaylistCard", () => ({
  MusicPlaylistCard: (props: { playlist: BaseItemDto }) =>
    mockRow(props.playlist),
}));
jest.mock("@/components/music/MusicFolderRow", () => ({
  MusicFolderRow: (props: { folder: BaseItemDto }) => mockRow(props.folder),
}));
jest.mock("@/components/music/MusicTrackItem", () => ({
  MusicTrackItem: (props: {
    track: BaseItemDto;
    onPlay: (track: BaseItemDto) => void;
  }) => mockRow(props.track, () => props.onPlay(props.track)),
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: {
    ref: React.Ref<unknown>;
    data: BaseItemDto[];
    renderItem: (row: { item: BaseItemDto }) => ReactNode;
    ListEmptyComponent?: ReactNode;
  }) => {
    const { Fragment, useImperativeHandle } = jest.requireActual("react");
    useImperativeHandle(props.ref, () => ({
      scrollToOffset: mockScrollToOffset,
      scrollToIndex: mockScrollToIndex,
    }));
    if (props.data.length === 0) return props.ListEmptyComponent;
    return props.data.map((item) => (
      <Fragment key={item.Id}>{props.renderItem({ item })}</Fragment>
    ));
  },
}));

/** Ten names for each letter A to Y, none for Z: "A00" to "Y09". */
const names = [..."ABCDEFGHIJKLMNOPQRSTUVWXY"].flatMap((letter) =>
  Array.from({ length: 10 }, (_, index) => `${letter}0${index}`),
);
const items = names.map((Name) => ({ Id: Name, Name }));

const show = async (list: ReactNode, firstName = "A00") => {
  const api = makeApi();
  const server = { failing: false, answer: Promise.resolve() };
  api.mock.onGet().reply(async ({ url }) => {
    await server.answer;
    if (server.failing) return [500];
    const query = new URL(url!).searchParams;
    if (query.get("filters") === "IsFolder") {
      return [
        200,
        { Items: items.map((item) => ({ ...item, IsFolder: true })) },
      ];
    }
    if (query.get("parentId") === "folder-1") return [200, { Items: [] }];
    // A song's sort name starts with its track number, which no bound cuts at.
    const isSongs = query.get("includeItemTypes") === "Audio";
    const from = isSongs ? null : query.get("nameStartsWithOrGreater");
    const below = isSongs ? null : query.get("nameLessThan");
    const listed = items.filter(
      ({ Name }) => (!from || Name >= from) && (!below || Name < below),
    );
    if (query.get("sortOrder") === "Descending") listed.reverse();
    const start = Number(query.get("startIndex"));
    const end = start + Number(query.get("limit"));
    return [
      200,
      { Items: listed.slice(start, end), TotalRecordCount: listed.length },
    ];
  });
  const store = createStore();
  store.set(apiAtom, api as never);
  store.set(userAtom, { Id: "user-1" });
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <HeaderHeightContext value={HEADER_HEIGHT}>{list}</HeaderHeightContext>
      </JotaiProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(firstName);
  return {
    server,
    client,
    requests: () =>
      api.mock.history.get.map(({ url }) => new URL(url!).searchParams),
  };
};

const RAIL_LABEL = "library.jump_to_letter";
const press = async (letter: string) => {
  const rail = screen.getByLabelText(RAIL_LABEL);
  await fireEvent(rail, "layout", {
    nativeEvent: { layout: { height: ALPHABET.length } },
  });
  const offset = ALPHABET.indexOf(letter) + 0.5;
  const touch = { nativeEvent: { pageY: offset, locationY: offset } };
  await fireEvent(rail, "responderGrant", touch);
  await fireEvent(rail, "responderRelease", touch);
};

const storePlaylistSort = (by: string, order: string) =>
  storage.set(
    MUSIC_PLAYLISTS_VIEW_KEY,
    JSON.stringify({ sort: { by, order }, covers: false }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockServerVersion = "10.11.5";
  storePlaylistSort("SortName", "Ascending");
});

describe.each([
  ["Artists", <ArtistsScreen key='artists' />],
  ["Albums", <AlbumsScreen key='albums' />],
  ["Playlists", <PlaylistsScreen key='playlists' />],
  ["Songs", <SongsScreen key='songs' />],
])("the letters beside %s", (_name, list) => {
  test("start the list at the letter, shown from its top", async () => {
    await show(list);
    await press("S");

    expect(await screen.findByText("S00")).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText("A00")).toBeNull());
    expect(screen.queryByText("R09")).toBeNull();
    expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
    expect(mockScrollToOffset).toHaveBeenCalledWith({
      offset: -HEADER_HEIGHT,
      animated: false,
    });
  });

  test("go back to the top at #, shown at once", async () => {
    const { server } = await show(list);
    await press("S");
    await screen.findByText("S00");

    // From the cache: it does not wait for the server.
    server.failing = true;
    await press("#");
    expect(screen.getByText("A00")).toBeOnTheScreen();
    expect(mockScrollToOffset).toHaveBeenCalledTimes(2);
  });

  test("stay when a letter has nothing at or after it", async () => {
    await show(list);
    await press("Z");
    expect(await screen.findByText("library.no_results")).toBeOnTheScreen();

    await press("B");
    expect(await screen.findByText("B00")).toBeOnTheScreen();
  });

  // Without a connection the rows on screen can be all there is.
  test("leave the list as it was when a jump fails", async () => {
    const { server } = await show(list);
    server.failing = true;
    await press("S");
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("library.jump_failed"),
    );
    expect(screen.getByText("A00")).toBeOnTheScreen();
    expect(mockScrollToOffset).not.toHaveBeenCalled();

    server.failing = false;
    await press("S");
    expect(await screen.findByText("S00")).toBeOnTheScreen();
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  test("go back to the last letter that loaded, not to one on its way", async () => {
    const { server } = await show(list);
    await press("M");
    await screen.findByText("M00");
    await waitFor(() => expect(screen.queryByText("A00")).toBeNull());

    server.failing = true;
    let answer = () => {};
    server.answer = new Promise((resolve) => {
      answer = resolve;
    });
    await press("S");
    await press("T");
    await act(async () => answer());
    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
    expect(screen.getByText("M00")).toBeOnTheScreen();
    expect(screen.getByLabelText(RAIL_LABEL).props.accessibilityValue).toEqual({
      text: "M",
    });
  });

  test("wait for the server's version", async () => {
    mockServerVersion = undefined;
    await show(list);
    expect(screen.queryByLabelText(RAIL_LABEL)).toBeNull();
  });
});

test("a song tapped after a jump plays on from there", async () => {
  await show(<SongsScreen />);
  await press("M");
  await fireEvent.press(await screen.findByText("M03"));

  await waitFor(() => expect(mockPlayTrack).toHaveBeenCalledTimes(1));
  const [track, queue] = mockPlayTrack.mock.calls[0];
  expect(track.Name).toBe("M03");
  // Past the 100 songs on screen, in the list's own order.
  expect(queue.map(({ Name }) => Name)).toEqual(
    names.slice(names.indexOf("M00")),
  );
});

test("playlists from Z to A start at the letter too", async () => {
  storePlaylistSort("SortName", "Descending");
  await show(<PlaylistsScreen />, "Y09");
  await press("C");
  expect(await screen.findByText("C09")).toBeOnTheScreen();
  await waitFor(() => expect(screen.queryByText("D00")).toBeNull());
});

test("playlists in another order have no letters", async () => {
  storePlaylistSort("DateCreated", "Ascending");
  await show(<PlaylistsScreen />);
  expect(screen.queryByLabelText(RAIL_LABEL)).toBeNull();
});

test("a folder scrolls to the letter below its floating header", async () => {
  await show(<MusicFolderContents folderId='folder-1' topInset={50} />);
  await press("C");
  expect(mockScrollToIndex).toHaveBeenCalledWith({
    index: names.indexOf("C00"),
    animated: false,
    viewOffset: -(HEADER_HEIGHT + 50),
  });
  await act(async () => {});
  expect(mockScrollToOffset).not.toHaveBeenCalled();
});

test("a song jump has the library counted once", async () => {
  const { requests } = await show(<SongsScreen />);
  const before = requests().length;
  await press("S");
  await screen.findByText("S00");
  const search = requests().slice(before, -1);
  expect(search.length).toBeGreaterThan(1);
  expect(
    search.filter((query) => query.get("enableTotalRecordCount") !== "false"),
  ).toHaveLength(1);
});

test.each([
  ["artists", <ArtistsScreen key='artists' />],
  ["albums", <AlbumsScreen key='albums' />],
  ["playlists", <PlaylistsScreen key='playlists' />],
])("only the whole list of %s is kept on disk", async (_name, list) => {
  const { client } = await show(list);
  const kept = () =>
    dehydrate(client, queryDehydrateOptions).queries.map(
      ({ queryKey }) => queryKey,
    );
  const whole = kept();
  expect(whole).toHaveLength(1);

  await press("S");
  await screen.findByText("S00");
  expect(kept()).toEqual(whole);

  await press("#");
  await screen.findByText("A00");
  expect(kept()).toEqual(whole);
});

test("playlists open at the top on the way back to the order by name", async () => {
  await show(<PlaylistsScreen />);
  await press("S");
  await screen.findByText("S00");
  await waitFor(() => expect(screen.queryByText("A00")).toBeNull());

  await act(async () =>
    mockPickSort({ by: "DateCreated", order: "Ascending" }),
  );
  mockScrollToOffset.mockClear();
  await act(async () => mockPickSort({ by: "SortName", order: "Ascending" }));
  expect(await screen.findByText("A00")).toBeOnTheScreen();
  expect(mockScrollToOffset).toHaveBeenCalledWith({
    offset: -HEADER_HEIGHT,
    animated: false,
  });
  expect(screen.getByLabelText(RAIL_LABEL).props.accessibilityValue).toEqual({
    text: undefined,
  });
});

// A list from a letter on leaves playlists out, or can be empty.
test.each(["S", "Z"])(
  "the whole list stands in for another order after a jump to %s",
  async (letter) => {
    const { server } = await show(<PlaylistsScreen />);
    await press(letter);
    await waitFor(() => expect(screen.queryByText("A00")).toBeNull());

    server.answer = new Promise(() => {});
    await act(async () =>
      mockPickSort({ by: "DateCreated", order: "Ascending" }),
    );
    expect(screen.getByText("A00")).toBeOnTheScreen();
  },
);
