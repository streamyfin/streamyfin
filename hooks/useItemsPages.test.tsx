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

/** What the grid does near its end. The page lands later: wait for it. */
const askForMore = (page: Pick<ReturnType<typeof usePage>, "fetchNextPage">) =>
  act(async () => void page.fetchNextPage());

const bothGenres: Selection = { genres: ["Drama", "Crime"], mode: ["genres"] };

test("loads the rest of a list when the grid asks for more", async () => {
  const server = makeItemsServer(
    movies(900, (index) => ({
      Genres: index % 250 === 0 ? ["Drama", "Crime"] : ["Drama"],
    })).concat(movies(2000, () => ({ Genres: ["Crime"] })).slice(900)),
  );
  const { result, shown } = await renderPage(server, bothGenres);
  const found = ["movie-0", "movie-250", "movie-500", "movie-750"];

  // Every page but the last adds an item, which is what makes a list whose
  // screen is not full yet ask again.
  for (let count = 1; count <= found.length; count++) {
    await waitFor(() => expect(shown()).toEqual(found.slice(0, count)));
    expect(result.current.hasNextPage).toBe(true);
    await askForMore(result.current);
  }

  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  expect(shown()).toEqual(found);
});

test("fetches nothing when the mode changes with a single pick", async () => {
  const server = makeItemsServer(movies(3));
  const { rerender, shown } = await renderPage(server, { genres: ["Drama"] });
  await waitFor(() => expect(shown()).toHaveLength(3));

  await rerender({ genres: ["Drama"], mode: ["genres"] });
  await act(() => new Promise((resolve) => setTimeout(resolve, 5)));

  expect(server.seen).toHaveLength(1);
  expect(shown()).toHaveLength(3);
});

test("cancels the page it is waiting for when a filter changes", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(0));
  const { rerender } = await renderPage(server, bothGenres);
  await waitFor(() => expect(server.lists()).toHaveLength(1));

  await rerender({ genres: ["Drama"] });

  await waitFor(() => expect(server.lists()[0].aborted).toBe(true));
});

test("cancels the page read ahead when a filter changes", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(200));
  const { rerender, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toHaveLength(200));
  await waitFor(() => expect(server.lists()).toHaveLength(2));

  await rerender({ genres: ["Drama"] });

  await waitFor(() => expect(server.lists()[1].aborted).toBe(true));
  await waitFor(() => expect(shown()).toHaveLength(36));
});

test("cancels every request when the page is left", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(200));
  const { result, shown, unmount } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toHaveLength(200));
  await waitFor(() => expect(server.lists()).toHaveLength(2));
  // The grid asked for more and waits for the page read ahead.
  await askForMore(result.current);

  await unmount();

  await waitFor(() => expect(server.lists()[1].aborted).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(server.lists()).toHaveLength(2);
});

// The list being left stays on screen until the one from the letter lands.
test("cancels the page read ahead when jumping to a letter", async () => {
  const server = makeItemsServer(movies(900));
  server.hold(at(200));
  const { rerender, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toHaveLength(200));
  await waitFor(() => expect(server.lists()).toHaveLength(2));
  const release = server.hold();

  await rerender({ ...bothGenres, letter: "N" });

  await waitFor(() => expect(server.lists()[1].aborted).toBe(true));
  expect(shown()).toHaveLength(200);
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
  await waitFor(() => expect(shown()).toHaveLength(30));

  expect(server.counts()).toHaveLength(2);
});

test("reads a list again from its start when the library changed", async () => {
  const library = movies(450);
  const server = makeItemsServer(library);
  const { result, client, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toHaveLength(200));
  await askForMore(result.current);
  await waitFor(() => expect(shown()).toHaveLength(400));

  library.unshift({ Id: "new", Name: "Movie", Genres: ["Crime", "Drama"] });
  const counted = server.counts().length;
  await act(() => client.invalidateQueries({ queryKey: ["library-items"] }));

  await waitFor(() => expect(shown()[0]).toBe("new"));
  expect(shown()).toHaveLength(400);
  expect(new Set(shown()).size).toBe(400);
  // A pick can have gained its first item, or lost its last one.
  expect(server.counts()).toHaveLength(counted + 2);
});

// The cursor of a page holds a promise and a function. React Query compares
// new data with the old one deeply, to keep what is equal: these two have to
// come through as the new page has them.
test("goes on from the page it read ahead after a refresh", async () => {
  const server = makeItemsServer(movies(450));
  const release = server.hold(at(200));
  const { result, client, shown } = await renderPage(server, bothGenres);
  await waitFor(() => expect(shown()).toHaveLength(200));
  await waitFor(() => expect(server.lists()).toHaveLength(2));
  const [firstItem] = result.current.data?.pages[0]?.Items ?? [];

  await act(() => client.invalidateQueries({ queryKey: ["library-items"] }));
  await waitFor(() => expect(server.lists()).toHaveLength(4));

  // The page read ahead for the old list is of no use to the new one.
  await waitFor(() =>
    expect(server.lists().map(({ aborted }) => aborted)).toEqual([
      false,
      true,
      false,
      false,
    ]),
  );
  expect(result.current.data?.pages[0]?.Items[0]).toBe(firstItem);

  await act(async () => release());
  await askForMore(result.current);
  await waitFor(() => expect(shown()).toHaveLength(400));
  expect(new Set(shown()).size).toBe(400);
  expect(server.lists().map(({ params }) => params.get("startIndex"))).toEqual([
    "0",
    "200",
    "0",
    "200",
    "400",
  ]);
});

// A new object would render the whole grid again after every refresh.
test("keeps the same data when a refresh finds nothing new", async () => {
  const server = makeItemsServer(movies(80));
  const { result, client, shown } = await renderPage(server, {
    genres: ["Drama"],
  });
  await waitFor(() => expect(shown()).toHaveLength(36));
  const before = result.current.data;

  await act(() => client.invalidateQueries({ queryKey: ["library-items"] }));
  await waitFor(() => expect(result.current.isFetching).toBe(false));

  expect(server.lists()).toHaveLength(2);
  expect(result.current.data).toBe(before);
});
