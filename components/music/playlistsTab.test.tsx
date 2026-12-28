import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import PlaylistsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/playlists";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import type { PlaylistSort } from "@/utils/music/playlistSort";

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.11.5",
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
jest.mock("@/components/music/MusicPlaylistCard", () => ({
  MusicPlaylistCard: (props: {
    playlist: { Name: string };
    width?: number;
  }) => {
    const { Text } = jest.requireActual("react-native");
    return (
      <Text>
        {props.width ? "cover" : "row"} {props.playlist.Name}
      </Text>
    );
  },
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: {
    data: { Id: string }[];
    renderItem: (row: { item: unknown }) => React.ReactNode;
    ListHeaderComponent: React.ReactNode;
    onEndReached: () => void;
  }) => {
    const { View } = jest.requireActual("react-native");
    return (
      <View testID='list' onEndReached={props.onEndReached}>
        {props.ListHeaderComponent}
        {props.data.map((item) => (
          <View key={item.Id}>{props.renderItem({ item })}</View>
        ))}
      </View>
    );
  },
}));

const PLAYLIST_COUNT = 60;
const all = Array.from({ length: PLAYLIST_COUNT }, (_, index) => ({
  Id: `p${index}`,
  Name: `Playlist ${index}`,
}));

const setup = async () => {
  const api = makeApi();
  let answer: Promise<void> | undefined;
  let isDown = false;
  api.mock.onGet().reply(async (config) => {
    await answer;
    if (isDown) return [503];
    const query = new URL(config.url ?? "", "https://x").searchParams;
    const start = Number(query.get("startIndex") ?? 0);
    const limit = Number(query.get("limit") ?? PLAYLIST_COUNT);
    return [
      200,
      {
        Items: all.slice(start, start + limit),
        TotalRecordCount: PLAYLIST_COUNT,
      },
    ];
  });
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  await render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={queryClient}>
        <PlaylistsScreen />
      </QueryClientProvider>
    </JotaiProvider>,
  );
  await screen.findByText("row Playlist 0");
  return {
    queryClient,
    fail: () => {
      isDown = true;
    },
    /** The server takes its time from here on, until what this returns is called. */
    holdAnswers: () => {
      let release = () => {};
      answer = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    requests: () =>
      api.mock.history.get.map(
        ({ url }) => new URL(url ?? "", "https://x").searchParams,
      ),
  };
};

beforeEach(() => clearMmkv());

describe("the Playlists tab", () => {
  test("asks for the last played first, as a list", async () => {
    const { requests } = await setup();
    const [query] = requests();
    expect(query.getAll("sortBy").join()).toBe("DatePlayed,SortName");
    expect(query.getAll("sortOrder").join()).toBe("Descending,Ascending");
    expect(screen.getByText("music.recently_played")).toBeOnTheScreen();
  });

  test("loads the next page where the last one ended", async () => {
    const { requests } = await setup();
    await fireEvent(screen.getByTestId("list"), "endReached");
    await screen.findByText("row Playlist 59");
    expect(requests().map((query) => query.get("startIndex"))).toEqual([
      "0",
      "40",
    ]);
  });

  // After a playlist was played the loaded pages are read again. The next page
  // asked for meanwhile cancelled that, and they kept their old order.
  test("does not ask for the next page while the list is refreshed", async () => {
    const { requests, queryClient, holdAnswers } = await setup();
    const release = holdAnswers();
    await act(async () => {
      queryClient.invalidateQueries({ queryKey: ["music-playlists"] });
    });
    await waitFor(() => expect(requests()).toHaveLength(2));

    await fireEvent(screen.getByTestId("list"), "endReached");
    expect(requests()).toHaveLength(2);
    await act(async () => release());
    // Then it is, as the list does not say again that its end was reached.
    await screen.findByText("row Playlist 59");
    expect(requests().map((query) => query.get("startIndex"))).toEqual([
      "0",
      "0",
      "40",
    ]);
  });

  // The pick is remembered: without the button it was the same after a restart.
  test("a sort that cannot be loaded leaves the list, and the button to pick another", async () => {
    const { fail } = await setup();
    fail();
    await act(async () => mockPickSort({ by: "Runtime", order: "Descending" }));

    await screen.findByText("music.playlists.sort_not_loaded");
    expect(screen.getByText("row Playlist 0")).toBeOnTheScreen();
    expect(
      screen.getByRole("button", { name: "music.sort.length" }),
    ).toBeOnTheScreen();
  });

  // The first sort in the cache has one page, the one on screen has them all.
  test("a sort that cannot be loaded takes no playlist off the list", async () => {
    const { requests, fail } = await setup();
    await act(async () => mockPickSort({ by: "SortName", order: "Ascending" }));
    // The list goes on only once this sort is the one on screen.
    await waitFor(async () => {
      await fireEvent(screen.getByTestId("list"), "endReached");
      expect(requests()).toHaveLength(3);
    });
    await screen.findByText("row Playlist 59");
    expect(screen.queryByText("music.playlists.sort_not_loaded")).toBeNull();

    fail();
    await act(async () => mockPickSort({ by: "Runtime", order: "Descending" }));
    await screen.findByText("music.playlists.sort_not_loaded");
    expect(screen.getByText("row Playlist 59")).toBeOnTheScreen();
  });

  // Each page of a random order would be drawn anew.
  test("asks for a random order in one go", async () => {
    const { requests } = await setup();
    await waitFor(() => {
      mockPickSort({ by: "Random", order: "Ascending" });
      expect(requests()).toHaveLength(2);
    });
    expect(requests()[1].get("sortBy")).toBe("Random");
    expect(requests()[1].get("limit")).toBeNull();
    await screen.findByText("row Playlist 59");
  });

  test("switches to covers and back without asking the server again", async () => {
    const { requests } = await setup();
    await fireEvent.press(
      screen.getByRole("button", { name: "music.playlists.show_as_covers" }),
    );
    expect(screen.getByText("cover Playlist 0")).toBeOnTheScreen();

    await fireEvent.press(
      screen.getByRole("button", { name: "music.playlists.show_as_list" }),
    );
    expect(screen.getByText("row Playlist 0")).toBeOnTheScreen();
    expect(requests()).toHaveLength(1);
  });
});
