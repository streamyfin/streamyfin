import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  keepPreviousData,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { PropsWithChildren } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItemsServer } from "@/test-utils/itemsServer";
import { alphabetJumpParams } from "@/utils/jellyfin/alphabetJump";
import {
  buildLibraryItemsQuery,
  type MatchList,
  matchAllLists,
} from "@/utils/library/libraryItemsQuery";
import { useItemsPages, usePrefetchPickCounts } from "./useItemsPages";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

/** `count` movies in name order that all have the genres and tags asked for. */
const movies = (
  count: number,
  describe: (index: number) => Partial<BaseItemDto> = () => ({
    Genres: ["Drama", "Crime", "War"],
  }),
): BaseItemDto[] =>
  Array.from({ length: count }, (_, index) => ({
    Id: `movie-${index}`,
    Name: `Movie ${String(index).padStart(5, "0")}`,
    ...describe(index),
  }));

interface Selection {
  genres: string[];
  /** The mode of the control, whatever the number of picks. */
  mode?: MatchList[];
  letter?: string;
}

/** What the filter list calls as picks are made. */
let prefetchPickCounts: ReturnType<typeof usePrefetchPickCounts>;

/** What a page does with the selection of its filter bar. */
const usePage = ({ genres, mode = [], letter }: Selection) => {
  const matchAll = matchAllLists(mode, { genres, tags: [] });
  const jump = alphabetJumpParams(letter ?? null, false);
  const request = {
    ...buildLibraryItemsQuery({
      userId: "user-1",
      libraryId: "library-1",
      collectionType: "movies",
      sortBy: "SortName",
      sortOrder: "Ascending",
      filterBy: [],
      genres,
      officialRatings: [],
      years: [],
      tags: [],
      matchAll,
    }),
    limit: 36,
  };
  prefetchPickCounts = usePrefetchPickCounts({ request });
  return useItemsPages({
    queryKey: ["library-items", "library-1", genres, matchAll, jump],
    request: { ...request, ...jump },
    placeholderData: letter ? keepPreviousData : undefined,
  });
};

const renderPage = async (
  server: ReturnType<typeof makeItemsServer>,
  selection: Selection,
) => {
  const store = createStore();
  store.set(apiAtom, server.api);
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const page = await renderHook(usePage, {
    initialProps: selection,
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>
        <JotaiProvider store={store}>{children}</JotaiProvider>
      </QueryClientProvider>
    ),
  });
  const shown = () =>
    page.result.current.data?.pages.flatMap(
      (one) => one?.Items.map(({ Id }) => Id) ?? [],
    ) ?? [];
  return { ...page, client, shown };
};

const at = (startIndex: number) => (params: URLSearchParams) =>
  params.get("limit") !== "0" && params.get("startIndex") === `${startIndex}`;

const bothGenres: Selection = { genres: ["Drama", "Crime"], mode: ["genres"] };

test("loads the rest of a list when the grid asks for more", async () => {
  const server = makeItemsServer(
    movies(900, (index) => ({
      Genres: index % 250 === 0 ? ["Drama", "Crime"] : ["Drama"],
    })).concat(movies(2000, () => ({ Genres: ["Crime"] })).slice(900)),
  );
  const { result, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toEqual(["movie-0"]));
  expect(result.current.isLoading).toBe(false);

  // Every page but the last adds an item, which is what makes a list whose
  // screen is not full yet ask again.
  const counts = [shown().length];
  while (result.current.hasNextPage) {
    await act(() => result.current.fetchNextPage());
    counts.push(shown().length);
  }

  expect(shown()).toEqual(["movie-0", "movie-250", "movie-500", "movie-750"]);
  expect(counts).toEqual([1, 2, 3, 4, 4]);
});

test("fetches nothing when the mode changes with a single pick", async () => {
  const server = makeItemsServer(movies(3));
  const { rerender, shown } = await renderPage(server, { genres: ["Drama"] });
  await waitFor(() => expect(shown()).toHaveLength(3));

  await rerender({ genres: ["Drama"], mode: ["genres"] });
  await act(async () => {});

  expect(server.seen).toHaveLength(1);
  expect(shown()).toHaveLength(3);
});

test("cancels the page it is waiting for when a filter changes", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(0));
  const { rerender } = await renderPage(server, bothGenres);
  await waitFor(() => expect(server.lists()).toHaveLength(1));

  await rerender({ genres: ["Drama"] });

  expect(server.lists()[0].aborted).toBe(true);
});

test("cancels the page read ahead when a filter changes", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(200));
  const { rerender, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(server.lists()).toHaveLength(2));
  expect(shown()).toHaveLength(200);

  await rerender({ genres: ["Drama"] });

  expect(server.lists()[1].aborted).toBe(true);
});

test("cancels every request when the page is left", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(200));
  const { result, unmount } = await renderPage(server, bothGenres);
  await waitFor(() => expect(server.lists()).toHaveLength(2));
  // The grid asked for more and waits for the page read ahead.
  await act(async () => void result.current.fetchNextPage());

  await unmount();

  expect(server.lists()[1].aborted).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(server.lists()).toHaveLength(2);
});

// The list being left stays on screen until the one from the letter lands.
test("cancels the page read ahead when jumping to a letter", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(200));
  const { rerender, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(server.lists()).toHaveLength(2));
  const release = server.hold();

  await rerender({ ...bothGenres, letter: "N" });

  expect(shown()).toHaveLength(200);
  expect(server.lists()[1].aborted).toBe(true);
  await act(async () => release());
  await waitFor(() => expect(shown()).toEqual([]));
});

test("asks nothing before the page knows what it lists", async () => {
  const server = makeItemsServer(movies(3));
  const store = createStore();
  store.set(apiAtom, server.api);
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });

  const { result } = await renderHook(
    () => useItemsPages({ queryKey: ["library-items"], request: null }),
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>
          <JotaiProvider store={store}>{children}</JotaiProvider>
        </QueryClientProvider>
      ),
    },
  );

  expect(result.current.isLoading).toBe(false);
  expect(server.seen).toHaveLength(0);
});

// The filter list applies as it closes. A letter chosen before does not
// outlive the change, so its bounds are no part of the counts either.
test("has the counts ready when the picks made in the list are applied", async () => {
  const server = makeItemsServer(movies(30));
  const { rerender, shown } = await renderPage(server, {
    genres: ["War"],
    letter: "M",
  });
  await waitFor(() => expect(shown()).toHaveLength(30));

  await act(async () => {
    prefetchPickCounts("genres", ["Drama"]);
    prefetchPickCounts("genres", ["Drama", "Crime"]);
  });
  await waitFor(() => expect(server.counts()).toHaveLength(2));
  const lists = server.lists().length;

  await rerender(bothGenres);
  await waitFor(() => expect(server.lists()).toHaveLength(lists + 1));

  expect(server.counts()).toHaveLength(2);
});

test("reads a list again from its start when the library changed", async () => {
  const library = movies(450);
  const server = makeItemsServer(library);
  const { result, client, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toHaveLength(200));
  await act(() => result.current.fetchNextPage());
  expect(shown()).toHaveLength(400);

  library.unshift({ Id: "new", Name: "Movie", Genres: ["Crime", "Drama"] });
  const counted = server.counts().length;
  await act(() => client.invalidateQueries({ queryKey: ["library-items"] }));

  expect(shown()).toHaveLength(400);
  expect(shown()[0]).toBe("new");
  expect(new Set(shown()).size).toBe(400);
  // A pick can have gained its first item, or lost its last one.
  expect(server.counts()).toHaveLength(counted + 2);
});
