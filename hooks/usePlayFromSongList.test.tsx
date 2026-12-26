import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { PropsWithChildren } from "react";
import {
  MUSIC_PLAY_QUEUE_MAX_ITEMS,
  MUSIC_TAP_QUEUE_TIMEOUT_MS,
} from "@/constants/Music";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { buildSongsPageQuery } from "@/utils/music/musicQueries";
import { usePlayFromSongList } from "./usePlayFromSongList";

const mockPlayTrack = jest.fn<void, [BaseItemDto, BaseItemDto[]]>();
let mockCurrentPlayTrack = mockPlayTrack;
let mockClaims = 0;
let mockNetwork = { isConnected: true, serverConnected: true };

jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({
    playTrack: mockCurrentPlayTrack,
    claimPlay: () => {
      const claim = ++mockClaims;
      return () => claim === mockClaims;
    },
  }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null) };
});
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => mockNetwork,
}));
jest.mock("@/utils/log", () => ({ writeInfoLog: () => undefined }));

const library = Array.from({ length: 2_000 }, (_, index) => ({
  Id: `song-${index}`,
}));
const buildPage = (page: { startIndex: number; limit: number }) =>
  buildSongsPageQuery("user-1", "library-1", page);

beforeEach(() => {
  jest.clearAllMocks();
  mockNetwork = { isConnected: true, serverConnected: true };
  mockCurrentPlayTrack = mockPlayTrack;
});
afterEach(() => jest.useRealTimers());

const setup = async (loaded: number, hasMore = true) => {
  const api = makeApi();
  api.mock.onGet(/\/Items/).reply(({ url }) => {
    const params = new URL(url!).searchParams;
    const start = Number(params.get("startIndex"));
    const end = start + Number(params.get("limit"));
    return [200, { Items: library.slice(start, end) }];
  });
  const store = createStore();
  store.set(apiAtom, api);
  const songs = library.slice(0, loaded);
  const { result, rerender } = await renderHook(
    () => usePlayFromSongList(songs, hasMore, buildPage),
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <JotaiProvider store={store}>{children}</JotaiProvider>
      ),
    },
  );
  return {
    api,
    songs,
    rerender: () => rerender(undefined),
    press: (index: number) => result.current(library[index]),
    tap: (index: number) => act(async () => result.current(library[index])),
  };
};

const played = () => {
  expect(mockPlayTrack).toHaveBeenCalledTimes(1);
  const [track, queue] = mockPlayTrack.mock.calls[0];
  return { track: track.Id, first: queue[0].Id, length: queue.length };
};

test("asks for nothing when the whole list is loaded", async () => {
  const { api, tap, songs } = await setup(40, false);
  await tap(3);
  expect(api.mock.history.get).toHaveLength(0);
  expect(mockPlayTrack).toHaveBeenCalledWith(library[3], songs);
});

test("asks only for the songs missing below the cap, in the list's order", async () => {
  const { api, tap } = await setup(100);
  await tap(3);
  const params = new URL(api.mock.history.get[0].url!).searchParams;
  expect(params.get("startIndex")).toBe("100");
  expect(params.get("limit")).toBe(String(MUSIC_PLAY_QUEUE_MAX_ITEMS - 100));
  expect(params.getAll("sortBy")).toEqual(["Name", "SortName"]);
  expect(params.getAll("includeItemTypes")).toEqual(["Audio"]);
  expect(played()).toEqual({
    track: "song-3",
    first: "song-0",
    length: MUSIC_PLAY_QUEUE_MAX_ITEMS,
  });
});

test("keeps a song tapped past the cap in the queue, with songs on both sides", async () => {
  const { tap } = await setup(800);
  await tap(790);
  expect(played()).toEqual({
    track: "song-790",
    first: "song-540",
    length: MUSIC_PLAY_QUEUE_MAX_ITEMS,
  });
  expect(mockPlayTrack.mock.calls[0][1]).toContainEqual(library[790]);
});

// A list loaded past the cap used to go to the player whole.
test("asks for nothing when enough songs are loaded around the tapped one", async () => {
  const { api, tap } = await setup(800);
  await tap(300);
  expect(api.mock.history.get).toHaveLength(0);
  expect(played()).toEqual({
    track: "song-300",
    first: "song-50",
    length: MUSIC_PLAY_QUEUE_MAX_ITEMS,
  });
});

test.each([
  ["the whole list is loaded", false, 200],
  ["the request fails", true, 500],
  ["the list turns out to end there", true, 200],
])("keeps to the cap near the end when %s", async (_, hasMore, status) => {
  const { api, tap } = await setup(800, hasMore);
  api.mock.onGet(/\/Items/).reply(status, { Items: [] });
  await tap(790);
  expect(played()).toEqual({
    track: "song-790",
    first: "song-300",
    length: MUSIC_PLAY_QUEUE_MAX_ITEMS,
  });
});

test.each([
  ["the phone", { isConnected: false, serverConnected: true }],
  ["the server", { isConnected: true, serverConnected: false }],
])("plays the loaded songs at once when %s is offline", async (_, network) => {
  mockNetwork = network;
  const { api, tap, songs } = await setup(100);
  await tap(3);
  expect(api.mock.history.get).toHaveLength(0);
  expect(mockPlayTrack).toHaveBeenCalledWith(library[3], songs);
});

test("plays the loaded songs when the request fails", async () => {
  const { api, tap, songs } = await setup(100);
  api.mock.onGet(/\/Items/).reply(500);
  await tap(3);
  expect(mockPlayTrack).toHaveBeenCalledTimes(1);
  expect(mockPlayTrack).toHaveBeenCalledWith(library[3], songs);
});

test("plays the loaded songs when the answer takes too long", async () => {
  const { api, tap, songs } = await setup(100);
  api.mock.onGet(/\/Items/).reply(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal?.addEventListener?.("abort", () => reject(new Error("aborted")));
      }),
  );
  jest.useFakeTimers();
  const pending = tap(3);
  await act(async () =>
    jest.advanceTimersByTimeAsync(MUSIC_TAP_QUEUE_TIMEOUT_MS - 1),
  );
  expect(mockPlayTrack).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTimeAsync(1));
  await pending;
  expect(mockPlayTrack).toHaveBeenCalledTimes(1);
  expect(mockPlayTrack).toHaveBeenCalledWith(library[3], songs);
});

test("gives way to something played while it waited", async () => {
  const { api, tap } = await setup(100);
  api.mock.onGet(/\/Items/).reply(() => {
    mockClaims += 1;
    return [200, { Items: library.slice(100, 500) }];
  });
  await tap(3);
  expect(api.mock.history.get).toHaveLength(1);
  expect(mockPlayTrack).not.toHaveBeenCalled();
});

// CodeRabbit on #2265: a receiver that came or went during the wait changes
// where `playTrack` sends the queue.
test("plays where the player plays once the answer arrives", async () => {
  const { api, press, rerender } = await setup(100);
  let answer = () => {};
  api.mock.onGet(/\/Items/).reply(
    () =>
      new Promise((resolve) => {
        answer = () => resolve([200, { Items: library.slice(100, 500) }]);
      }),
  );
  let pending: Promise<void> | undefined;
  await act(async () => {
    pending = press(3);
  });
  await waitFor(() => expect(api.mock.history.get).toHaveLength(1));

  const playTrackNow = jest.fn<void, [BaseItemDto, BaseItemDto[]]>();
  mockCurrentPlayTrack = playTrackNow;
  await rerender();
  await act(async () => {
    answer();
    await pending;
  });

  expect(playTrackNow).toHaveBeenCalledWith(
    library[3],
    library.slice(0, MUSIC_PLAY_QUEUE_MAX_ITEMS),
  );
  expect(mockPlayTrack).not.toHaveBeenCalled();
});
