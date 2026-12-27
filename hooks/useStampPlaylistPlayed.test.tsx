import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { makeApi } from "@/test-utils/jellyfinApi";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import type { ItemPages } from "@/utils/music/longestCachedList";
import { useStampPlaylistPlayed } from "./useStampPlaylistPlayed";

const mockLogError = jest.fn();
jest.mock("@/utils/log", () => ({
  logAndCaptureError: (...args: unknown[]) => mockLogError(...args),
}));
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});

const LIST = ["music-playlists", "library-1", "user-1", "DatePlayed"];

const setup = async () => {
  const api = makeApi();
  const store = createStore();
  store.set(apiAtom, api);
  store.set(userAtom, { Id: "user-1" });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  queryClient.setQueryData(LIST, []);
  const { result } = await renderHook(() => useStampPlaylistPlayed(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      </Provider>
    ),
  });
  const isStale = () => queryClient.getQueryState(LIST)?.isInvalidated;
  return { api, stamp: result.current, isStale, queryClient };
};

beforeEach(() => {
  mockLogError.mockClear();
  jest.useFakeTimers({ now: new Date("2026-12-27T18:00:00.000Z") });
});
afterEach(() => {
  jest.useRealTimers();
});

describe("useStampPlaylistPlayed", () => {
  test("dates the playlist, and only that, then refreshes the lists", async () => {
    const { api, stamp, isStale } = await setup();
    api.mock.onPost().reply(200, {});

    await act(() => stamp("playlist-1"));

    const [request] = api.mock.history.post;
    expect(request.url).toContain("/UserItems/playlist-1/UserData");
    expect(request.url).toContain("userId=user-1");
    // Played would mark the playlist as watched.
    expect(JSON.parse(request.data)).toEqual({
      LastPlayedDate: "2026-12-27T18:00:00.000Z",
    });
    expect(isStale()).toBe(true);
  });

  test("leaves a random order as it is, and dates the playlist in it", async () => {
    const { api, stamp, queryClient } = await setup();
    const random = ["music-playlists", "library-1", "user-1", "Random"];
    const other = { Id: "playlist-2", UserData: { Key: "2" } };
    const played = { Id: "playlist-1", UserData: { Key: "1", PlayCount: 3 } };
    queryClient.setQueryData(random, {
      pages: [{ items: [other, played], totalCount: 2, startIndex: 0 }],
      pageParams: [0],
    });
    api.mock.onPost().reply(200, {});

    await act(() => stamp("playlist-1"));

    expect(queryClient.getQueryState(random)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryData(random)).toMatchObject({
      pages: [
        {
          items: [
            other,
            {
              Id: "playlist-1",
              UserData: {
                PlayCount: 3,
                LastPlayedDate: "2026-12-27T18:00:00.000Z",
              },
            },
          ],
        },
      ],
    });
  });

  const randomOf = (userId: string) => [
    "music-playlists",
    "library-1",
    userId,
    "Random",
  ];
  const cacheRandom = (queryClient: QueryClient, userId: string) =>
    queryClient.setQueryData(randomOf(userId), {
      pages: [
        {
          items: [{ Id: "playlist-1", UserData: { Key: "1" } }],
          totalCount: 1,
          startIndex: 0,
        },
      ],
      pageParams: [0],
    });
  const cachedDate = (queryClient: QueryClient, userId: string) =>
    queryClient.getQueryData<ItemPages>(randomOf(userId))?.pages[0].items[0]
      .UserData?.LastPlayedDate;

  test("never dates it in the list of another account", async () => {
    const { api, stamp, queryClient } = await setup();
    cacheRandom(queryClient, "user-1");
    cacheRandom(queryClient, "user-2");
    api.mock.onPost().reply(200, {});

    await act(() => stamp("playlist-1"));

    expect(cachedDate(queryClient, "user-1")).toBe("2026-12-27T18:00:00.000Z");
    expect(cachedDate(queryClient, "user-2")).toBeUndefined();
  });

  test("keeps the newer of two plays when the first is answered last", async () => {
    const { api, stamp, queryClient } = await setup();
    cacheRandom(queryClient, "user-1");
    let answerFirst!: () => void;
    api.mock
      .onPost()
      .replyOnce(
        () =>
          new Promise((resolve) => {
            answerFirst = () => resolve([200, {}]);
          }),
      )
      .onPost()
      .reply(200, {});

    await act(async () => {
      const first = stamp("playlist-1");
      await jest.advanceTimersByTimeAsync(2000);
      await stamp("playlist-1");
      answerFirst();
      await first;
    });

    expect(cachedDate(queryClient, "user-1")).toBe("2026-12-27T18:00:02.000Z");
  });

  test("a server that refuses is logged, and never stops the music", async () => {
    const { api, stamp, isStale } = await setup();
    api.mock.onPost().reply(500);

    await act(() => stamp("playlist-1"));

    expect(mockLogError).toHaveBeenCalledTimes(1);
    expect(isStale()).toBe(false);
  });
});
