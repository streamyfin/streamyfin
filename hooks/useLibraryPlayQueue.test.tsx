import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { NavigationContext } from "expo-router/react-navigation";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { PropsWithChildren } from "react";
import { toast } from "sonner-native";
import { PLAY_QUEUE_MAX_ITEMS } from "@/constants/Playback";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItemsServer } from "@/test-utils/itemsServer";
import { makeApi } from "@/test-utils/jellyfinApi";
import { shuffleQueueAtom } from "@/utils/atoms/shuffleQueue";
import type { LibraryItemsFilter } from "@/utils/library/libraryItemsQuery";
import { useLibraryPlayQueue } from "./useLibraryPlayQueue";
import { usePlaybackManager } from "./usePlaybackManager";
import { useShuffleQueue } from "./useShuffleQueue";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);

const mockPlayMedia = jest.fn();

// BitrateSelector is a React component module; only the BITRATES table matters.
// A new function on every render, as the real hook hands out.
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia:
    () =>
    (...args: unknown[]) =>
      mockPlayMedia(...args),
}));
jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    getDownloadedItemById: () => undefined,
    getDownloadedItems: () => [],
    updateDownloadedItem: () => {},
  }),
}));
// Asked of the server otherwise, ahead of the items a test looks at.
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "12.0.0",
}));
const movie = (id: string, extra: BaseItemDto = {}): BaseItemDto => ({
  Id: id,
  Type: "Movie",
  Name: id,
  ...extra,
});

const horrorMovies: LibraryItemsFilter = {
  userId: "user-1",
  libraryId: "library-1",
  collectionType: "movies",
  sortBy: "SortName",
  sortOrder: "Ascending",
  filterBy: [],
  genres: ["Horror"],
  officialRatings: ["R"],
  years: [],
  tags: [],
};

const setup = (items: BaseItemDto[] | null) => {
  const api = makeApi();
  if (items) {
    api.mock.onGet(/\/Items/).reply(200, { Items: items });
  } else {
    api.mock.onGet(/\/Items/).reply(500);
  }
  const store = createStore();
  store.set(apiAtom, api);
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>{children}</JotaiProvider>
    </QueryClientProvider>
  );
  return { api, client, store, wrapper };
};

const start = async (
  wrapper: ReturnType<typeof setup>["wrapper"],
  action: "playAll" | "shuffle",
) => {
  const { result } = await renderHook(() => useLibraryPlayQueue(horrorMovies), {
    wrapper,
  });
  await act(() => result.current[action]());
};

const neighbours = async (
  wrapper: ReturnType<typeof setup>["wrapper"],
  item: BaseItemDto,
) => {
  const { result } = await renderHook(() => usePlaybackManager({ item }), {
    wrapper,
  });
  return {
    previous: result.current.previousItem?.Id,
    next: result.current.nextItem?.Id,
  };
};

describe("library Play All and Shuffle", () => {
  test("Shuffle on a filtered movie library plays a random filtered movie and continues the queue", async () => {
    // The server already answers in a random order.
    const picked = [movie("c"), movie("a"), movie("b")];
    const { api, wrapper } = setup(picked);

    await start(wrapper, "shuffle");

    const request = new URL(api.mock.history.get[0].url ?? "").searchParams;
    expect(request.getAll("sortBy")).toEqual(["Random"]);
    expect(request.getAll("genres")).toEqual(["Horror"]);
    expect(request.getAll("officialRatings")).toEqual(["R"]);
    expect(request.getAll("includeItemTypes")).toEqual(["Movie"]);
    expect(request.get("parentId")).toBe("library-1");
    expect(request.get("limit")).toBe(String(PLAY_QUEUE_MAX_ITEMS));

    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "c", offline: false }),
      // The whole queue goes along: a SyncPlay group plays it together.
      {
        preserveShuffleQueue: true,
        item: picked[0],
        queueItemIds: ["c", "a", "b"],
      },
    );

    // A movie belongs to no series: the queue is what names its neighbours.
    expect(await neighbours(wrapper, picked[0])).toEqual({ next: "a" });
    expect(await neighbours(wrapper, picked[1])).toEqual({
      previous: "c",
      next: "b",
    });
    expect(await neighbours(wrapper, picked[2])).toEqual({ previous: "a" });
    // An item opened some other way does not inherit them.
    expect(await neighbours(wrapper, movie("elsewhere"))).toEqual({});
  });

  test("Play All keeps the library's order and skips an item with no media file", async () => {
    const { api, store, wrapper } = setup([
      movie("missing", { LocationType: "Virtual" }),
      movie("a"),
      movie("b"),
    ]);

    await start(wrapper, "playAll");

    const request = new URL(api.mock.history.get[0].url ?? "").searchParams;
    expect(request.getAll("sortBy")[0]).toBe("SortName");
    expect(request.getAll("sortOrder")).toEqual(["Ascending"]);
    expect(mockPlayMedia.mock.calls[0][0].itemId).toBe("a");
    expect(store.get(shuffleQueueAtom)?.items.map((i) => i.Id)).toEqual([
      "a",
      "b",
    ]);
  });

  // The buttons live in header options set from an effect: callbacks that
  // changed on every render rebuilt the header on every render.
  test("hands out the same callbacks for as long as the filters stay the same", async () => {
    const { wrapper } = setup([]);
    const { result, rerender } = await renderHook(
      () => useLibraryPlayQueue(horrorMovies),
      { wrapper },
    );
    const { playAll, shuffle } = result.current;

    await rerender(undefined);

    expect(result.current.playAll).toBe(playAll);
    expect(result.current.shuffle).toBe(shuffle);
  });

  test("shuffling a series plays every episode that has a file, once", async () => {
    const { store, wrapper } = setup([]);
    const episodes: BaseItemDto[] = [
      { Id: "e1", Type: "Episode" },
      { Id: "e2", Type: "Episode" },
      { Id: "e3", Type: "Episode", LocationType: "Virtual" },
    ];
    const { result } = await renderHook(() => useShuffleQueue(), { wrapper });

    await act(async () => {
      result.current.startShuffle(episodes, { isOffline: true });
    });

    const queued = store.get(shuffleQueueAtom)?.items.map((i) => i.Id) ?? [];
    expect([...queued].sort()).toEqual(["e1", "e2"]);
    expect(mockPlayMedia.mock.calls[0][0]).toMatchObject({
      itemId: queued[0],
      offline: true,
    });
  });

  // With the native player nothing else stops it: the movie would present
  // over whatever screen the user moved on to.
  test("starts nothing when the answer arrives after the page lost focus", async () => {
    const { store, wrapper: Providers } = setup([movie("a")]);
    const navigation = { isFocused: () => false } as never;

    await start(
      ({ children }) => (
        <NavigationContext.Provider value={navigation}>
          <Providers>{children}</Providers>
        </NavigationContext.Provider>
      ),
      "shuffle",
    );

    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(store.get(shuffleQueueAtom)).toBeNull();
  });

  // The filter atoms are shared between library screens: until this one has
  // its own selection, a queue would be built from another library's.
  test("asks for nothing before the library has filters of its own", async () => {
    const { api, wrapper } = setup([movie("a")]);
    const { result } = await renderHook(() => useLibraryPlayQueue(null), {
      wrapper,
    });

    await act(() => result.current.playAll());

    expect(api.mock.history.get).toHaveLength(0);
    expect(mockPlayMedia).not.toHaveBeenCalled();
  });

  test("says so instead of opening a player when nothing can be played", async () => {
    const { store, wrapper } = setup([]);

    await start(wrapper, "shuffle");

    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(store.get(shuffleQueueAtom)).toBeNull();
    expect(toast).toHaveBeenCalledWith("library.no_results");
  });

  test("reports a failed request and can be tried again", async () => {
    const { api, wrapper } = setup(null);
    const { result } = await renderHook(
      () => useLibraryPlayQueue(horrorMovies),
      { wrapper },
    );

    await act(() => result.current.shuffle());
    expect(toast.error).toHaveBeenCalledWith("common.something_went_wrong");
    expect(mockPlayMedia).not.toHaveBeenCalled();

    api.mock.onGet(/\/Items/).reply(200, { Items: [movie("a")] });
    await act(() => result.current.shuffle());
    expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  });

  // In a large library the items with every genre picked take seconds to find.
  describe("while it looks for the items with every genre picked", () => {
    const dramaAndCrime: LibraryItemsFilter = {
      ...horrorMovies,
      genres: ["Drama", "Crime"],
      matchAll: ["genres"],
    };

    const startLooking = async () => {
      const server = makeItemsServer([
        movie("a", { Genres: ["Drama", "Crime"] }),
      ]);
      const { store, wrapper } = setup([]);
      store.set(apiAtom, server.api);
      server.hold();
      const view = await renderHook(useLibraryPlayQueue, {
        initialProps: dramaAndCrime,
        wrapper,
      });
      await act(async () => void view.result.current.shuffle());
      await waitFor(() => expect(server.seen).toHaveLength(2));
      return { server, view };
    };

    const expectDropped = async (
      server: Awaited<ReturnType<typeof startLooking>>["server"],
    ) => {
      await waitFor(() =>
        expect(server.seen.every(({ aborted }) => aborted)).toBe(true),
      );
      expect(mockPlayMedia).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    };

    test("stops once the filters change", async () => {
      const { server, view } = await startLooking();

      await view.rerender(horrorMovies);

      await expectDropped(server);
      await waitFor(() => expect(view.result.current.isStarting).toBe(false));
    });

    test("stops once the page is left", async () => {
      const { server, view } = await startLooking();

      await view.unmount();

      await expectDropped(server);
    });

    // Cancelled while it counts again, a pick is back at the 0 it had before.
    test("stays silent when a cancelled start comes back empty", async () => {
      const server = makeItemsServer([movie("a", { Genres: ["Drama"] })]);
      const { client, store, wrapper } = setup([]);
      store.set(apiAtom, server.api);
      const view = await renderHook(useLibraryPlayQueue, {
        initialProps: dramaAndCrime,
        wrapper,
      });
      await act(() => view.result.current.shuffle());
      expect(toast).toHaveBeenCalledTimes(1);
      await client.invalidateQueries({ refetchType: "none" });
      server.hold();
      await act(async () => void view.result.current.shuffle());
      await waitFor(() => expect(server.seen).toHaveLength(4));

      await view.rerender(horrorMovies);

      await waitFor(() => expect(view.result.current.isStarting).toBe(false));
      expect(server.seen.slice(2).every(({ aborted }) => aborted)).toBe(true);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(mockPlayMedia).not.toHaveBeenCalled();
    });
  });
});
