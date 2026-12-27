import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { SIMILAR_ITEMS_LIMIT } from "@/constants/Recommendations";
import { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { useInvalidatePlaybackProgressCache } from "./useRevalidatePlaybackProgressCache";

jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);

let mockDownloads: { item: { Id: string } }[] = [];
const mockTriggerRefresh = jest.fn();
const mockSync = jest.fn(
  async (_id: string, _options?: { stamp?: string }) => "unchanged",
);
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItems: () => mockDownloads,
    triggerRefresh: mockTriggerRefresh,
  }),
}));
jest.mock("./useTwoWaySync", () => ({
  useTwoWaySync: () => ({ syncPlaybackStateDetailed: mockSync }),
}));

beforeEach(() => {
  mockDownloads = [];
  mockTriggerRefresh.mockClear();
  mockSync.mockReset();
  mockSync.mockImplementation(async () => "unchanged");
});

const revalidateWith = async (client: QueryClient, store = createStore()) => {
  const { result } = await renderHook(
    () => useInvalidatePlaybackProgressCache(),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>
          <JotaiProvider store={store}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );
  await result.current();
};

describe("useInvalidatePlaybackProgressCache", () => {
  // A similar-items row draws each poster's watched badge and never goes stale
  // by itself: without this, an item marked as played from the row kept
  // looking unplayed for as long as the list stayed cached.
  test("marks the similar items of every page for a refetch", async () => {
    // No garbage collection timer: it keeps Jest from exiting.
    const client = new QueryClient({
      defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
    });
    const similarKey = ["similarItems", "series-1", SIMILAR_ITEMS_LIMIT];
    const unrelatedKey = ["libraries"];
    client.setQueryData(similarKey, [{ Id: "series-2" }]);
    client.setQueryData(unrelatedKey, []);

    await revalidateWith(client);

    expect(client.getQueryState(similarKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(unrelatedKey)?.isInvalidated).toBe(false);
  });

  // The local progress is shared by every account on the device: a pull to
  // refresh or a Home mount right after another user signed in used to send
  // the previous user's offline progress into this one. Only the offline
  // sync, which knows who queued it, may push.
  test("only takes the server's state, never sends a download's", async () => {
    mockDownloads = [
      { item: { Id: "episode-1" } },
      { item: { Id: "episode-2" } },
    ];

    await revalidateWith(new QueryClient());

    expect(mockSync.mock.calls).toEqual([["episode-1"], ["episode-2"]]);
  });

  test("refreshes the downloads views once a download took the server's state", async () => {
    mockDownloads = [
      { item: { Id: "episode-1" } },
      { item: { Id: "episode-2" } },
    ];
    mockSync.mockImplementation(async (id: string) =>
      id === "episode-2" ? "pulled" : "unchanged",
    );

    await revalidateWith(new QueryClient());
    expect(mockTriggerRefresh).toHaveBeenCalledTimes(1);

    mockTriggerRefresh.mockClear();
    mockSync.mockImplementation(async () => "unchanged");
    await revalidateWith(new QueryClient());
    expect(mockTriggerRefresh).not.toHaveBeenCalled();
  });
});

// Their posters show watched state. A short playback can end inside the refresh
// interval, so returning to Home would otherwise reuse the old posters.
test("marks the Streamystats poster rows for a refetch", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  const rows = [
    ["streamystats", "watchlist", 1, "server"],
    ["streamystats", "recommendations", "items", "Movie", ["movie"]],
  ];
  const listKey = ["streamystats", "watchlists", "server"];
  for (const key of [...rows, listKey]) client.setQueryData(key, []);
  await revalidateWith(client);
  for (const key of rows)
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  expect(client.getQueryState(listKey)?.isInvalidated).toBe(false);
});

// The series Play button reads AllEpisodes, not the selected season's episodes.
test("playback completion refreshes the series target without waiting for polling", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  const keys = [
    ["series", "show"],
    ["AllEpisodes", "show"],
  ];
  for (const key of keys) client.setQueryData(key, []);
  await revalidateWith(client);
  for (const key of keys)
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

describe("TV playback invalidation during an outstanding read", () => {
  const queryKey = ["item", "movie"];
  const subscriptions: (() => void)[] = [];

  beforeEach(() => {
    stubReactNative({ isTV: true });
    jest.useFakeTimers();
  });

  afterEach(() => {
    for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
    jest.useRealTimers();
  });

  const startRead = () => {
    const store = createStore();
    store.set(apiAtom, makeApi());
    store.set(userAtom, { Id: "user-1" });
    const client = new QueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
    });
    let finish!: (played: boolean) => void;
    const oldResponse = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const request = jest.fn(async () => true).mockReturnValueOnce(oldResponse);
    const options = { queryKey, queryFn: request, staleTime: 60_000 };
    client.setQueryData(queryKey, false);
    const observer = new QueryObserver(client, options);
    subscriptions.push(observer.subscribe(() => {}));

    // A forced read starts with cached data. Play joins that same request
    // before the screen's observer becomes disabled.
    const read = observer.refetch();
    const play = client.fetchQuery({ ...options, staleTime: 0 });
    observer.setOptions({ ...options, enabled: false });
    expect(request).toHaveBeenCalledTimes(1);
    return {
      client,
      store,
      options,
      request,
      observer,
      finish,
      read,
      play,
    };
  };

  test("an old answer cannot consume a newer playback invalidation", async () => {
    const { client, store, options, request, observer, finish, read, play } =
      startRead();
    await revalidateWith(client, store);
    await revalidateWith(client, store);
    expect(request).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);

    finish(false);
    await expect(play).resolves.toBe(false);
    await read;
    expect(request).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);

    jest.advanceTimersByTime(5_000);
    observer.setOptions(options);
    await waitFor(() => expect(observer.getCurrentResult().data).toBe(true));
    expect(request).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
  });

  test("a second observer returning before settlement gets one fresh read", async () => {
    const { client, store, options, request, finish, play } = startRead();
    await revalidateWith(client, store);
    await revalidateWith(client, store);
    const other = new QueryObserver(client, options);
    subscriptions.push(other.subscribe(() => {}));
    expect(request).toHaveBeenCalledTimes(1);

    finish(false);
    await expect(play).resolves.toBe(false);
    await waitFor(() => expect(other.getCurrentResult().data).toBe(true));
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("an already active consumer still refreshes through React Query", async () => {
    const { client, store, options, request, finish, read, play } = startRead();
    const other = new QueryObserver(client, options);
    subscriptions.push(other.subscribe(() => {}));
    // The normal active invalidation may supersede the cached refetch.
    const settled = Promise.allSettled([read, play]);
    await revalidateWith(client, store);
    finish(false);
    await settled;

    expect(other.getCurrentResult().data).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("removing a query cannot invalidate a replacement with the same key", async () => {
    const { client, store, options, finish, read, play } = startRead();
    await revalidateWith(client, store);
    const settled = Promise.allSettled([read, play]);
    client.removeQueries({ queryKey });

    const replacement = jest.fn(async () => false);
    client.setQueryData(queryKey, true);
    const other = new QueryObserver(client, {
      ...options,
      queryFn: replacement,
    });
    subscriptions.push(other.subscribe(() => {}));
    finish(false);
    await settled;

    expect(replacement).not.toHaveBeenCalled();
    expect(other.getCurrentResult().data).toBe(true);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
  });

  test("settlement cannot start another request after sign-out", async () => {
    const { client, store, options, request, observer, finish, read, play } =
      startRead();
    await revalidateWith(client, store);
    observer.setOptions(options);
    // Auth can clear before the old screen has finished unmounting.
    store.set(userAtom, null);
    store.set(apiAtom, null);
    finish(false);
    await Promise.all([read, play]);

    expect(request).toHaveBeenCalledTimes(1);
  });
});
