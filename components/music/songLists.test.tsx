// Spec for the two song lists that load page by page: the Songs tab,
// app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/songs.tsx, and a folder. It
// lives here because Expo Router turns every file under app/ into a route.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  onlineManager,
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
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import SongsScreen from "@/app/(auth)/(tabs)/(libraries,pinned)/music/[libraryId]/songs";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { MusicFolderContents } from "./MusicFolderContents";
import { MusicLibraryIdContext } from "./MusicLibraryContext";

const PAGE = 100;
const TOTAL = 250;

const mockPlayTrack = jest.fn<void, [BaseItemDto, BaseItemDto[]]>();
const mockList: { reachEnd?: () => void } = {};

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({
    playTrack: mockPlayTrack,
    claimPlay: () => () => true,
  }),
}));
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: true, serverConnected: true }),
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "10.11.5",
}));
jest.mock("@/hooks/useMusicPlayQueue", () => ({
  useMusicPlayQueue: () => ({
    playAll: () => {},
    shuffle: () => {},
    isStarting: false,
  }),
}));
jest.mock("@/utils/log", () => ({ writeInfoLog: () => undefined }));
jest.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@shopify/flash-list", () => ({
  FlashList: (props: {
    data: BaseItemDto[];
    renderItem: (row: { item: BaseItemDto }) => ReactNode;
    ListFooterComponent: ReactNode;
    onEndReached: () => void;
  }) => {
    const { Fragment } = jest.requireActual("react");
    mockList.reachEnd = props.onEndReached;
    return (
      <>
        {props.data.map((item) => (
          <Fragment key={item.Id}>{props.renderItem({ item })}</Fragment>
        ))}
        {props.ListFooterComponent}
      </>
    );
  },
}));
// The row's press, without its artwork and download state.
jest.mock("@/components/music/MusicTrackItem", () => ({
  MusicTrackItem: ({
    track,
    queue,
    onPlay,
  }: {
    track: BaseItemDto;
    queue?: BaseItemDto[];
    onPlay?: (track: BaseItemDto) => void;
  }) => {
    const { Text } = jest.requireActual("react-native");
    return (
      <Text
        onPress={() =>
          onPlay ? onPlay(track) : mockPlayTrack(track, queue ?? [track])
        }
      >
        {track.Id}
      </Text>
    );
  },
}));
jest.mock("@/components/music/MusicFolderRow", () => ({
  MusicFolderRow: () => null,
}));
jest.mock("@/components/music/MusicPlayAllHeader", () => ({
  MusicPlayAllHeader: () => null,
}));
jest.mock("@/components/music/TrackOptionsSheets", () => ({
  TrackOptionsSheets: () => null,
}));

const songs = Array.from({ length: TOTAL }, (_, index) => ({
  Id: `song-${index}`,
  Type: "Audio" as const,
}));

beforeEach(() => jest.clearAllMocks());
afterEach(() => onlineManager.setOnline(true));

// Offline, React Query pauses the retries: the query never turns failed.
test("does not call the Songs tab empty while its retries are paused", async () => {
  const api = makeApi();
  api.mock.onGet(/includeItemTypes=Audio/).reply(500);
  const store = createStore();
  store.set(apiAtom, api as never);
  store.set(userAtom, { Id: "user-1" });
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: Number.POSITIVE_INFINITY,
        networkMode: "offlineFirst",
        retry: 1,
        retryDelay: 0,
      },
    },
  });
  onlineManager.setOnline(false);
  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <MusicLibraryIdContext value='library-1'>
          <SongsScreen />
        </MusicLibraryIdContext>
      </JotaiProvider>
    </QueryClientProvider>,
  );

  // Waited for on screen: the cache changes before the screen renders it.
  expect(await screen.findByText("common.something_went_wrong")).toBeTruthy();
  expect(screen.queryByText("music.no_songs")).toBeNull();
  expect(
    client.getQueryCache().findAll({ fetchStatus: "paused" }),
  ).toHaveLength(1);
});

const showEmptySongs = async () => {
  const api = makeApi();
  const server = { failing: false, answer: Promise.resolve() };
  api.mock.onGet(/includeItemTypes=Audio/).reply(async () => {
    await server.answer;
    return server.failing ? [500] : [200, { Items: [], TotalRecordCount: 0 }];
  });
  const store = createStore();
  store.set(apiAtom, api as never);
  store.set(userAtom, { Id: "user-1" });
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const open = () =>
    render(
      <QueryClientProvider client={client}>
        <JotaiProvider store={store}>
          <MusicLibraryIdContext value='library-1'>
            <SongsScreen />
          </MusicLibraryIdContext>
        </JotaiProvider>
      </QueryClientProvider>,
    );
  const { unmount } = await open();
  await screen.findByText("music.no_songs");
  return { client, server, open, close: unmount };
};

// The empty answer stays in the cache, and used to be read as the last word.
test("says a Songs tab that was empty could not be loaded again", async () => {
  const { server, open, close } = await showEmptySongs();
  await close();

  server.failing = true;
  await open();
  expect(await screen.findByText("common.something_went_wrong")).toBeTruthy();
  expect(screen.queryByText("music.no_songs")).toBeNull();

  server.failing = false;
  await fireEvent.press(screen.getByRole("button", { name: "home.retry" }));
  expect(await screen.findByText("music.no_songs")).toBeTruthy();
});

// The refetch keeps the failed state, and a button that stays put looks dead.
test("shows that a Songs tab that was empty is loading again", async () => {
  const { client, server } = await showEmptySongs();
  server.failing = true;
  await act(() => client.refetchQueries());
  expect(await screen.findByText("home.retry")).toBeTruthy();

  let answer = () => {};
  server.answer = new Promise((resolve) => {
    answer = resolve;
  });
  // What Retry does. A press would wait for the answer.
  await act(async () => {
    void client.refetchQueries();
  });
  // Waited for on screen: the cache changes before the screen renders it.
  await waitFor(() => expect(screen.queryByText("home.retry")).toBeNull());
  expect(client.isFetching()).toBe(1);
  expect(screen.queryByText("music.no_songs")).toBeNull();

  await act(async () => answer());
  expect(await screen.findByText("home.retry")).toBeTruthy();
});

describe.each([
  [
    "the Songs tab",
    <MusicLibraryIdContext key='songs' value='library-1'>
      <SongsScreen />
    </MusicLibraryIdContext>,
  ],
  ["a folder", <MusicFolderContents key='folder' folderId='folder-1' />],
])("%s of 250 songs", (_name, list) => {
  const show = async () => {
    const api = makeApi();
    const starts: number[] = [];
    const server = { failing: false };
    api.mock.onGet(/filters=IsFolder/).reply(200, { Items: [] });
    api.mock.onGet(/includeItemTypes=Audio/).reply(({ url }) => {
      const params = new URL(url!).searchParams;
      const start = Number(params.get("startIndex"));
      starts.push(start);
      if (server.failing) return [500];
      const end = start + Number(params.get("limit"));
      return [200, { Items: songs.slice(start, end), TotalRecordCount: TOTAL }];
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
        <JotaiProvider store={store}>{list}</JotaiProvider>
      </QueryClientProvider>,
    );
    await screen.findByText("song-0");
    return { starts, server };
  };

  // Playback used to stop at the last song the screen had loaded.
  test("plays a tapped song on through the songs not loaded yet", async () => {
    await show();
    expect(screen.queryByText(`song-${PAGE}`)).toBeNull();

    await fireEvent.press(screen.getByText("song-3"));

    await waitFor(() => expect(mockPlayTrack).toHaveBeenCalledTimes(1));
    const [track, queue] = mockPlayTrack.mock.calls[0];
    expect(track.Id).toBe("song-3");
    expect(queue.map(({ Id }) => Id)).toEqual(songs.map(({ Id }) => Id));
  });

  // The list used to end there, as if it were complete.
  test("says a later page failed, and asks again only on Retry", async () => {
    const { starts, server } = await show();
    server.failing = true;
    await act(async () => mockList.reachEnd?.());
    await screen.findByText("common.something_went_wrong");
    expect(screen.getByText("song-0")).toBeOnTheScreen();

    await act(async () => mockList.reachEnd?.());
    expect(starts).toEqual([0, PAGE]);

    server.failing = false;
    await fireEvent.press(screen.getByRole("button", { name: "home.retry" }));
    await screen.findByText(`song-${PAGE}`);
    expect(starts).toEqual([0, PAGE, PAGE]);
    expect(screen.queryByText("common.something_went_wrong")).toBeNull();
  });
});
