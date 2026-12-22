import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { PropsWithChildren } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeItemsServer } from "@/test-utils/itemsServer";
import { beforeLetterParams } from "@/utils/jellyfin/alphabetJump";
import {
  buildLibraryItemsQuery,
  type MatchList,
  matchAllLists,
} from "@/utils/library/libraryItemsQuery";
import { isCountable, useItemsGrid } from "./useItemsGrid";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

/** Movies for each letter; every other one is a crime film as well. */
const makeMovies = (each: number): BaseItemDto[] =>
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].flatMap((letter) =>
    Array.from({ length: each }, (_, index) => {
      const name = `${letter}${String(index).padStart(2, "0")}`;
      const Genres = index % 2 === 0 ? ["Drama", "Crime"] : ["Drama"];
      return { Id: name, Name: name, Genres };
    }),
  );
const crimesOf = (library: BaseItemDto[]) =>
  library
    .filter(({ Genres }) => Genres?.includes("Crime"))
    .map(({ Id }) => Id);
const movies = makeMovies(20);
const all = movies.map(({ Id }) => Id);
const crimes = crimesOf(movies);

interface Selection {
  genres?: string[];
  mode?: MatchList[];
  jump?: { letter: string; serial: number };
}

const usePage = ({ genres = [], mode = [], jump }: Selection) => {
  const matchAll = matchAllLists(mode, { genres, tags: [] });
  return useItemsGrid({
    queryKey: ["library-items", "library-1", genres, matchAll],
    listKey: [...genres, ...matchAll].join(),
    request: {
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
    },
    jump: jump
      ? { before: beforeLetterParams(jump.letter, false), serial: jump.serial }
      : null,
  });
};

const renderGrid = async (
  server: ReturnType<typeof makeItemsServer>,
  selection: Selection = {},
) => {
  const store = createStore();
  store.set(apiAtom, server.api);
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const grid = await renderHook(usePage, {
    initialProps: selection,
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>
        <JotaiProvider store={store}>{children}</JotaiProvider>
      </QueryClientProvider>
    ),
  });
  return {
    ...grid,
    client,
    /** What every place shows, null when it is empty. */
    places: () => {
      const {
        items = [],
        first = 0,
        length = 0,
      } = grid.result.current.shown ?? {};
      return Array.from(
        { length },
        (_, index) => items[index - first]?.Id ?? null,
      );
    },
    /** What the list reports once these places are on the screen. */
    scrollTo: (from: number, to: number) =>
      act(async () =>
        grid.result.current.onViewableItemsChanged({
          viewableItems: Array.from({ length: to - from + 1 }, (_, index) => ({
            index: from + index,
          })),
        }),
      ),
  };
};

type Grid = Awaited<ReturnType<typeof renderGrid>>;

/** Every place that shows something shows what the list has there. */
const expectInPlace = ({ places }: Grid, list: unknown[]) =>
  places().forEach((id, index) => {
    if (id !== null) expect(id).toBe(list[index]);
  });

const both: Selection = { genres: ["Drama", "Crime"], mode: ["genres"] };

test("is as long as the list before the rest of it is read", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server);

  await waitFor(() => expect(grid.places()).toHaveLength(520));

  expect(grid.places().slice(0, 36)).toEqual(all.slice(0, 36));
  expect(grid.places().slice(36)).toEqual(Array(484).fill(null));
  // One request: the first page tells how long the list is.
  expect(server.seen).toHaveLength(1);
});

test("reads on as the screen comes near what is empty", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(520));

  await grid.scrollTo(0, 11);
  expect(server.lists()).toHaveLength(1);

  await grid.scrollTo(15, 26);
  await waitFor(() => expect(grid.places()[71]).toBe(all[71]));
  expectInPlace(grid, all);
});

test.each<[string, Selection, unknown[], number]>([
  ["any list", {}, all, 260],
  ["a list whose picks must all match", both, crimes, 130],
])("opens %s at the place of a letter", async (_name, selection, list, at) => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server, selection);
  await waitFor(() => expect(grid.places()).toHaveLength(list.length));

  await grid.rerender({ ...selection, jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.places()[at - 1]).toBe(list[at - 1]));

  expect(grid.result.current.shown?.openAt).toBe(at);
  expect(grid.places()[at]).toBe("N00");
  expect(grid.places()).toHaveLength(list.length);
  expectInPlace(grid, list);

  // Up to the top, a screen at a time, nothing is missing or moves.
  for (let from = at - 12; from >= 0; from -= 10) {
    await grid.scrollTo(from, from + 11);
    await waitFor(() => expect(grid.places()[from]).toBe(list[from]));
    expectInPlace(grid, list);
  }
});

test("opens at the last item for a letter behind it", async () => {
  const server = makeItemsServer(movies.slice(0, 300));
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(300));

  await grid.rerender({ jump: { letter: "Z", serial: 1 } });
  await waitFor(() => expect(grid.places()[299]).toBe(all[299]));

  expect(grid.result.current.shown?.openAt).toBe(299);
  expect(grid.places()).toHaveLength(300);
});

test("keeps what a jump leaves until the letter is there", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(520));
  const release = server.hold();

  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  expect(grid.places()[0]).toBe("A00");
  expect(grid.result.current.isJumping).toBe(true);
  expect(grid.result.current.shown?.serial).toBe(0);

  await act(async () => release());
  await waitFor(() => expect(grid.result.current.isJumping).toBe(false));
  expect(grid.places()[260]).toBe("N00");
});

test("stays as it is when the place of a letter cannot be told", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server, both);
  await waitFor(() => expect(grid.places()).toHaveLength(260));
  // The list itself arrives. Only the films of either genre are not counted.
  const recover = server.fail(
    (params) =>
      params.has("nameLessThan") && params.getAll("genres").length > 1,
  );

  await grid.rerender({ ...both, jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.result.current.failedAt).toBeGreaterThan(0));
  expect(grid.result.current.shown?.serial).toBe(0);
  expect(grid.result.current.isJumping).toBe(false);
  expectInPlace(grid, crimes);

  recover();
  await act(async () => grid.result.current.retry());
  await waitFor(() => expect(grid.places()[130]).toBe("N00"));
  expect(grid.result.current.failedAt).toBe(0);
  expectInPlace(grid, crimes);
});

test("misses nothing when only a refresh of the counts failed", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server, { jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.places()[259]).toBe(all[259]));
  server.fail((params) => params.get("limit") === "0");

  await act(() =>
    grid.client.invalidateQueries({ queryKey: ["library-items"] }),
  );
  await waitFor(() => expect(grid.client.isFetching()).toBe(0));
  const counted = server.counts().length;
  expect(counted).toBeGreaterThan(1);

  expect(grid.result.current.failedAt).toBe(0);
  await grid.scrollTo(260, 271);
  expect(server.counts()).toHaveLength(counted);
});

test("stays in its place while the counts are refreshed one by one", async () => {
  // Too many to be read up to an end, which would tell their places anyway.
  const library = makeMovies(60);
  const server = makeItemsServer(library);
  const grid = await renderGrid(server, {
    ...both,
    jump: { letter: "N", serial: 1 },
  });
  await waitFor(() => expect(grid.places()[390]).toBe("N00"));
  await waitFor(() => expect(grid.places()).toHaveLength(780));
  await waitFor(() => expect(grid.client.isFetching()).toBe(0));

  // Not in the list, but in the counts of Drama and of either genre.
  library.unshift({ Id: "A", Name: "A", Genres: ["Drama"] });
  const release = server.hold(
    (params) =>
      params.get("limit") === "0" && params.getAll("genres").length > 1,
  );
  await act(async () => {
    void grid.client.invalidateQueries({ queryKey: ["library-items"] });
  });
  // Only those of either genre are left, in the list and before the letter.
  await waitFor(() => expect(grid.client.isFetching()).toBe(2));
  expect(grid.places()).toHaveLength(780);
  expectInPlace(grid, crimesOf(library));

  await act(async () => release());
  await waitFor(() => expect(grid.client.isFetching()).toBe(0));
  expect(grid.places()).toHaveLength(780);
  expectInPlace(grid, crimesOf(library));
});

test("asks again when a letter that failed is tapped again", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(520));
  const recover = server.fail((params) => params.get("startIndex") === "260");

  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.result.current.failedAt).toBeGreaterThan(0));
  expect(grid.places()[0]).toBe("A00");

  recover();
  await grid.rerender({ jump: { letter: "N", serial: 2 } });
  await waitFor(() => expect(grid.places()[260]).toBe("N00"));
  expect(grid.result.current.failedAt).toBe(0);
});

test("starts over from a screen that is far from what was read", async () => {
  const server = makeItemsServer(movies);
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(520));

  await grid.scrollTo(400, 411);
  await waitFor(() => expect(grid.places()[411]).toBe(all[411]));
  await waitFor(() => expect(grid.places()[399]).toBe(all[399]));

  expectInPlace(grid, all);
  // One request each way, and none for the places in between.
  expect(server.lists().map(({ params }) => params.get("startIndex"))).toEqual([
    "0",
    "400",
    "364",
  ]);

  await grid.scrollTo(0, 11);
  await waitFor(() => expect(grid.places()[11]).toBe(all[11]));
  expectInPlace(grid, all);
});

test("goes back to the top of a list whose picks must all match", async () => {
  const server = makeItemsServer(
    movies.concat(
      Array.from({ length: 900 }, (_, index) => ({
        Id: `Z${index + 100}`,
        Name: `Z${index + 100}`,
        Genres: ["Drama", "Crime"],
      })),
    ),
  );
  const grid = await renderGrid(server, {
    ...both,
    jump: { letter: "Z", serial: 1 },
  });
  await waitFor(() => expect(grid.places()[250]).toBe("Z00"));

  await grid.scrollTo(0, 11);
  await waitFor(() => expect(grid.places()[11]).toBe(crimes[11]));
  expect(grid.places()).toHaveLength(1160);
});

test("leaves no empty place when there are fewer items than counted", async () => {
  // Counted by the server, and dropped from its pages.
  const unreadable = ["A03", "Z19"];
  const server = makeItemsServer(movies, { unreadable });
  const grid = await renderGrid(server, { jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.places()).toHaveLength(520));

  // Up to the top, then down to the end, never faster than it is read.
  const up = Array.from({ length: 27 }, (_, index) => 260 - index * 10);
  const down = Array.from({ length: 51 }, (_, index) => index * 10);
  for (const from of [...up, ...down]) {
    await grid.scrollTo(from, from + 11);
    await waitFor(() =>
      expect(grid.places().slice(from, from + 12)).not.toContain(null),
    );
  }

  await waitFor(() =>
    expect(grid.places()).toEqual(
      all.filter((id) => !unreadable.includes(id!)),
    ),
  );
});

test("grows with what is read when the list takes too many counts", async () => {
  const genres = ["Drama", "Crime", "1", "2", "3", "4"];
  const request = { genres, matchAll: ["genres" as const] };
  expect(isCountable({ ...request, genres: genres.slice(0, 5) })).toBe(true);
  expect(isCountable(request)).toBe(false);

  const server = makeItemsServer(
    movies.map((movie) => ({ ...movie, Genres: genres })),
  );
  const grid = await renderGrid(server, { genres, mode: ["genres"] });
  await waitFor(() => expect(grid.places()).toEqual(all.slice(0, 200)));

  await grid.scrollTo(180, 191);
  await waitFor(() => expect(grid.places()).toEqual(all.slice(0, 400)));
  // One count for each genre, to find the smallest.
  expect(server.counts()).toHaveLength(6);
});

test("tells an empty list from one that is on its way", async () => {
  const server = makeItemsServer(movies);
  const release = server.hold();
  const grid = await renderGrid(server, { genres: ["War"] });
  expect(grid.result.current.isLoading).toBe(true);

  await act(async () => release());
  await waitFor(() => expect(grid.result.current.isLoading).toBe(false));
  expect(grid.places()).toEqual([]);
});
