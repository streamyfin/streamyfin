import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { type PropsWithChildren, useEffect } from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { beforeLetterParams } from "@/utils/jellyfin/alphabetJump";
import { type GridJump, useItemsGrid } from "./useItemsGrid";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const LIMIT = 36;

const movie = (Name: string, ...Genres: string[]): BaseItemDto => ({
  Id: Name,
  Name,
  Genres,
});
/** Twenty movies for each letter, A00 to Z19. Every other one is a crime film. */
const makeMovies = () =>
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].flatMap((letter) =>
    Array.from({ length: 20 }, (_, index) =>
      movie(
        `${letter}${String(index).padStart(2, "0")}`,
        ...(index % 2 === 0 ? ["Crime"] : []),
      ),
    ),
  );
const idsOf = (items: (BaseItemDto | undefined)[]) =>
  items.map((item) => item?.Id ?? null);
const all = idsOf(makeMovies());

/**
 * A server that lists `library`, which a test can change. It counts the
 * `unreadable` ones and leaves them out of what it answers, as Jellyfin does.
 */
const listServer = (library: BaseItemDto[], unreadable: string[] = []) => {
  const api = makeApi();
  const asked: URLSearchParams[] = [];
  let gate: Promise<void> | undefined;
  let isFailing = (_params: URLSearchParams) => false;
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    const params = new URL(url!).searchParams;
    asked.push(params);
    const fails = isFailing(params);
    await gate;
    if (fails) return [503, {}];
    const genres = params.getAll("genres");
    const below = params.get("nameLessThan");
    const found = library.filter(
      ({ Name, Genres }) =>
        (!below || Name! < below) &&
        (genres.length === 0 || genres.some((name) => Genres?.includes(name))),
    );
    const start = Number(params.get("startIndex"));
    return [
      200,
      {
        Items: found
          .slice(start, start + Number(params.get("limit")))
          .filter(({ Id }) => !unreadable.includes(Id!)),
        TotalRecordCount: found.length,
      },
    ];
  });
  const isPage = (params: URLSearchParams) =>
    params.get("limit") === String(LIMIT);
  return {
    api,
    /** The pages asked for, by their number. */
    pages: () =>
      asked
        .filter(isPage)
        .map((params) => Number(params.get("startIndex")) / LIMIT),
    counts: () => asked.filter((params) => !isPage(params)).length,
    forget: () => {
      asked.length = 0;
    },
    /** Answers wait until the function it returns is called. */
    hold: () => {
      let release = () => {};
      gate = new Promise((resolve) => {
        release = resolve;
      });
      return () => act(async () => release());
    },
    /** Every request, whatever it asks for. */
    asked: () => asked.map(String),
    /** Answers these pages, or the counts, with an error until recovered. */
    fail: (part: number | "count") => {
      isFailing = (params) =>
        part === "count"
          ? !isPage(params)
          : isPage(params) && Number(params.get("startIndex")) === part * LIMIT;
      return () => {
        isFailing = () => false;
      };
    },
  };
};

interface Selection {
  genres?: string[];
  jump?: { letter: string; serial: number };
  /** Whether the page knows what to ask for. */
  isReady?: boolean;
}

const usePage = ({ genres = [], jump, isReady = true }: Selection) =>
  useItemsGrid({
    queryKey: ["library-items", "library-1", genres],
    request: isReady ? { parentId: "library-1", genres, limit: LIMIT } : null,
    jump: jump
      ? ({
          before: beforeLetterParams(jump.letter, false),
          serial: jump.serial,
        } satisfies GridJump)
      : null,
  });

const makeClient = () =>
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });

const renderGrid = async (
  server: ReturnType<typeof listServer>,
  selection: Selection = {},
  client = makeClient(),
) => {
  const store = createStore();
  store.set(apiAtom, server.api);
  /** What each render was given to draw. */
  const drawn: unknown[] = [];
  const useWatchedPage = (selection: Selection) => {
    const page = usePage(selection);
    useEffect(() => {
      drawn.push(page.shown?.places);
    });
    return page;
  };
  const grid = await renderHook(useWatchedPage, {
    initialProps: selection,
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>
        <JotaiProvider store={store}>{children}</JotaiProvider>
      </QueryClientProvider>
    ),
  });
  const settled = async () => {
    await waitFor(() => expect(client.isFetching()).toBe(0));
    // What has come is shown a turn later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  return {
    ...grid,
    client,
    settled,
    drawn,
    /** What every place shows, null when it is empty. */
    places: () => idsOf(grid.result.current.shown?.places ?? []),
    openAt: () => grid.result.current.shown?.openAt,
    /** What the list reports once twelve places from this one are on screen. */
    scrollTo: async (from: number) => {
      await act(async () =>
        grid.result.current.onViewableItemsChanged({
          viewableItems: Array.from({ length: 12 }, (_, index) => ({
            index: from + index,
          })),
        }),
      );
      await settled();
    },
    refresh: async () => {
      await act(async () => {
        void client.invalidateQueries({ queryKey: ["library-items"] });
      });
      await settled();
    },
  };
};

type Grid = Awaited<ReturnType<typeof renderGrid>>;

/** What the screen shows from this place on. */
const screenAt = (grid: Grid, from: number) =>
  grid.places().slice(from, from + 12);

/** Every place that shows something shows what the list has there. */
const expectInPlace = ({ places }: Grid, list: unknown[]) =>
  places().forEach((id, index) => {
    if (id !== null) expect(id).toBe(list[index]);
  });

const openMovies = async (server = listServer(makeMovies())) => {
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(520));
  return { server, grid };
};

test("is as long as the list before the rest of it is read", async () => {
  const { server, grid } = await openMovies();

  expect(grid.places().slice(0, 36)).toEqual(all.slice(0, 36));
  expect(grid.places().slice(36)).toEqual(Array(484).fill(null));
  // One request: the first page tells how long the list is.
  expect(server.pages()).toEqual([0]);
  expect(server.counts()).toBe(0);
});

test("reads on as the screen comes near what is empty", async () => {
  const { server, grid } = await openMovies();

  await grid.scrollTo(0);
  expect(server.pages()).toEqual([0]);

  await grid.scrollTo(15);
  expect(server.pages()).toEqual([0, 1]);
  expect(grid.places()[71]).toBe(all[71]);
  expectInPlace(grid, all);
});

test("reads where the screen was scrolled to, and nothing in between", async () => {
  const { server, grid } = await openMovies();

  await grid.scrollTo(400);
  expect(screenAt(grid, 400)).toEqual(all.slice(400, 412));
  expect(server.pages()).toEqual([0, 10, 11]);

  // Back at the top, what was read is still there.
  await grid.scrollTo(0);
  expect(screenAt(grid, 0)).toEqual(all.slice(0, 12));
  expect(server.pages()).toEqual([0, 10, 11]);
  expectInPlace(grid, all);
});

// The page is a large one, and every card on it is drawn with it.
test("renders the page for what is read, not for where the screen is", async () => {
  const { grid } = await openMovies();
  await grid.scrollTo(0);
  grid.drawn.length = 0;

  await grid.scrollTo(20);
  expect(grid.drawn).toEqual([grid.result.current.shown?.places]);

  for (const from of [30, 40, 20, 0]) await grid.scrollTo(from);
  await grid.refresh();
  expect(grid.drawn).toHaveLength(1);
});

test("opens at the place of a letter, with what is around it", async () => {
  const { server, grid } = await openMovies();
  await grid.scrollTo(0);

  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(260));
  await grid.settled();

  // The titles before the letter as well: they share its row.
  expect(grid.places().slice(252, 272)).toEqual(all.slice(252, 272));
  expect(grid.places()).toHaveLength(520);
  expect(server.pages()).toEqual([0, 6, 7]);
  expect(server.counts()).toBe(1);

  // Up to the top, a screen at a time, nothing is missing or moves.
  for (let from = 248; from >= 0; from -= 10) {
    await grid.scrollTo(from);
    expect(screenAt(grid, from)).toEqual(all.slice(from, from + 12));
    expectInPlace(grid, all);
  }
});

test("opens at the last item for a letter behind it", async () => {
  const grid = await renderGrid(listServer(makeMovies().slice(0, 300)));
  await waitFor(() => expect(grid.places()).toHaveLength(300));

  await grid.rerender({ jump: { letter: "Z", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(299));

  expect(grid.places()).toHaveLength(300);
  expect(grid.places()[299]).toBe(all[299]);
});

// The screenful from the last letter on can reach past the end of the list.
test("opens at the last letter without the page behind the list", async () => {
  const server = listServer(makeMovies().slice(0, 501));
  const grid = await renderGrid(server);
  await grid.settled();
  server.fail(14);

  await grid.rerender({ jump: { letter: "Z", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(500));
  await grid.settled();

  expect(server.pages()).toContain(14);
  expect(grid.places()[500]).toBe("Z00");
  expect(grid.result.current.isJumping).toBe(false);
  expect(grid.result.current.failedAt).toBe(0);
});

test("opens at the top for a letter that nothing comes before", async () => {
  const { server, grid } = await openMovies();
  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(260));
  const counts = server.counts();

  await grid.rerender({ jump: { letter: "#", serial: 2 } });
  expect(grid.result.current.shown).toMatchObject({ openAt: 0, serial: 2 });
  expect(server.counts()).toBe(counts);
});

test("keeps what a jump leaves until the letter is there", async () => {
  const { server, grid } = await openMovies();
  const release = server.hold();

  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  expect(grid.places()[0]).toBe("A00");
  expect(grid.result.current.isJumping).toBe(true);
  expect(grid.result.current.shown?.serial).toBe(0);

  await release();
  await waitFor(() => expect(grid.result.current.isJumping).toBe(false));
  expect(grid.places()[260]).toBe("N00");
});

test("opens at a letter tapped before anything was there", async () => {
  const server = listServer(makeMovies());
  const release = server.hold();
  const grid = await renderGrid(server);
  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  expect(grid.result.current.shown).toBeNull();
  expect(grid.result.current.isLoading).toBe(true);

  await release();
  await waitFor(() => expect(grid.openAt()).toBe(260));
  expect(grid.places()[260]).toBe("N00");
  expect(grid.places()).toHaveLength(520);
});

test("goes back to the same letter without asking anything", async () => {
  const { server, grid } = await openMovies();
  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(260));
  await grid.scrollTo(100);
  server.forget();

  await grid.rerender({ jump: { letter: "N", serial: 2 } });
  expect(grid.result.current.shown).toMatchObject({ openAt: 260, serial: 2 });
  expect(server.pages()).toEqual([]);
  expect(server.counts()).toBe(0);
});

test("counts to a letter again when the list has changed", async () => {
  const library = makeMovies();
  const { grid } = await openMovies(listServer(library));
  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(260));

  library.unshift(movie("A"));
  await grid.refresh();
  // The letter was gone to already: the grid does not follow it.
  expect(grid.openAt()).toBe(260);

  await grid.rerender({ jump: { letter: "N", serial: 2 } });
  await waitFor(() => expect(grid.openAt()).toBe(261));
  await grid.settled();
  expect(grid.places()[261]).toBe("N00");
});

test("stays as it is when the place of a letter cannot be told", async () => {
  const { server, grid } = await openMovies();
  const recover = server.fail("count");

  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.result.current.failedAt).toBeGreaterThan(0));
  expect(grid.result.current.shown?.serial).toBe(0);
  expect(grid.result.current.isJumping).toBe(false);
  expect(grid.places()[0]).toBe("A00");

  recover();
  await act(async () => grid.result.current.retry());
  await waitFor(() => expect(grid.places()[260]).toBe("N00"));
  expect(grid.openAt()).toBe(260);
  expect(grid.result.current.failedAt).toBe(0);
});

test("asks again when a letter that failed is tapped again", async () => {
  const { server, grid } = await openMovies();
  const recover = server.fail(7);

  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.result.current.failedAt).toBeGreaterThan(0));
  expect(grid.result.current.shown?.serial).toBe(0);

  recover();
  await grid.rerender({ jump: { letter: "N", serial: 2 } });
  await waitFor(() => expect(grid.openAt()).toBe(260));
  expect(grid.places()[260]).toBe("N00");
  expect(grid.result.current.failedAt).toBe(0);
});

test("misses a page in the middle only while it is on the screen", async () => {
  const { server, grid } = await openMovies();
  const recover = server.fail(3);

  // A screenful away: nothing is missing yet, but it is asked for.
  await grid.scrollTo(85);
  expect(server.pages()).toContain(3);
  expect(grid.result.current.failedAt).toBe(0);

  await grid.scrollTo(100);
  expect(grid.result.current.failedAt).toBeGreaterThan(0);
  expect(screenAt(grid, 100)).toEqual([
    ...all.slice(100, 108),
    ...Array(4).fill(null),
  ]);
  // What is below was read all the same.
  await grid.scrollTo(144);
  expect(screenAt(grid, 144)).toEqual(all.slice(144, 156));
  expect(grid.result.current.failedAt).toBe(0);

  await grid.scrollTo(110);
  expect(grid.result.current.failedAt).toBeGreaterThan(0);
  recover();
  await act(async () => grid.result.current.retry());
  await grid.settled();
  expect(screenAt(grid, 110)).toEqual(all.slice(110, 122));
  expect(grid.result.current.failedAt).toBe(0);
});

test("refreshes only what is near the screen, and the rest once it is", async () => {
  const library = makeMovies();
  const { server, grid } = await openMovies(listServer(library));
  for (const from of [40, 80, 120, 400]) await grid.scrollTo(from);
  server.forget();

  library.unshift(movie("A"));
  const now = idsOf(library);
  await grid.refresh();
  expect(server.pages()).toEqual([10, 11]);
  expect(grid.places()).toHaveLength(521);
  expect(screenAt(grid, 400)).toEqual(now.slice(400, 412));

  await grid.scrollTo(0);
  expect(server.pages()).toEqual([10, 11, 0]);
  expect(screenAt(grid, 0)).toEqual(now.slice(0, 12));
});

test.each<[string, (library: BaseItemDto[]) => void]>([
  ["added", (library) => library.splice(30, 0, movie("B09a"))],
  ["removed", (library) => library.splice(30, 1)],
  ["added at the end", (library) => library.push(movie("Z99"))],
])("leaves no gap for a title %s meanwhile", async (_, change) => {
  const library = makeMovies();
  const { grid } = await openMovies(listServer(library));
  // Both ends are read, and the list changes without a word.
  await grid.scrollTo(508);
  await grid.scrollTo(0);
  change(library);

  const down = Array.from({ length: 52 }, (_, index) => index * 10);
  for (const from of down) {
    await grid.scrollTo(from);
    expect(screenAt(grid, from)).not.toContain(null);
  }

  await grid.refresh();
  for (const from of down) await grid.scrollTo(from);
  expect(grid.places()).toEqual(idsOf(library));
});

test("gets shorter with its list", async () => {
  const library = makeMovies();
  const { grid } = await openMovies(listServer(library));
  await grid.scrollTo(400);

  library.length = 50;
  await grid.refresh();
  expect(grid.places()).toHaveLength(50);

  // The list on the screen ends there now, and reports it.
  await grid.scrollTo(38);
  await grid.scrollTo(0);
  expect(grid.places()).toEqual(idsOf(library));

  library.length = 0;
  await grid.refresh();
  expect(grid.places()).toEqual([]);
  expect(grid.result.current.isLoading).toBe(false);
});

test("leaves no empty place for what the server cannot read", async () => {
  const unreadable = ["A03", "Z19"];
  const server = listServer(makeMovies(), unreadable);
  const grid = await renderGrid(server, { jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.places().length).toBeGreaterThan(0));

  const up = Array.from({ length: 27 }, (_, index) => 260 - index * 10);
  const down = Array.from({ length: 51 }, (_, index) => index * 10);
  for (const from of [...up, ...down]) await grid.scrollTo(from);

  expect(grid.places()).toEqual(all.filter((id) => !unreadable.includes(id!)));
});

test("shows what was there before at once, and reads it again", async () => {
  const library = makeMovies();
  const server = listServer(library);
  const client = makeClient();
  const before = await renderGrid(server, {}, client);
  await waitFor(() => expect(before.places()).toHaveLength(520));
  await before.scrollTo(30);
  await before.unmount();
  server.forget();
  // Time enough for the clock to tell the two visits apart.
  await new Promise((resolve) => setTimeout(resolve, 5));

  library.unshift(movie("A"));
  const release = server.hold();
  const grid = await renderGrid(server, {}, client);
  expect(screenAt(grid, 30)).toEqual(all.slice(30, 42));

  await release();
  await grid.settled();
  expect(server.pages()).toEqual([0]);
  expect(grid.places()[0]).toBe("A");
  await grid.scrollTo(30);
  expect(server.pages()).toEqual([0, 1]);
  expect(screenAt(grid, 30)).toEqual(idsOf(library).slice(30, 42));
});

test("asks for nothing before it knows what to ask for", async () => {
  const server = listServer(makeMovies());
  const client = makeClient();
  const before = await renderGrid(server, {}, client);
  await waitFor(() => expect(before.places()).toHaveLength(520));
  await before.unmount();
  server.forget();

  // What is left of an earlier visit does not count either.
  const grid = await renderGrid(server, { isReady: false }, client);
  expect(grid.result.current.shown).toBeNull();
  expect(server.pages()).toEqual([]);

  await grid.rerender({ isReady: true });
  await grid.settled();
  expect(grid.places().slice(0, 36)).toEqual(all.slice(0, 36));
  expect(grid.places()).toHaveLength(520);
});

// The list still reports its rows then: asked without a request, the server
// would answer with everything it has.
test("asks for nothing more once it no longer knows what to ask for", async () => {
  const server = listServer(makeMovies());
  const grid = await renderGrid(server);
  await waitFor(() => expect(grid.places()).toHaveLength(520));
  await grid.settled();
  await grid.rerender({ isReady: false });
  server.forget();

  await grid.scrollTo(200);
  // Such a request has no limit either, so `pages` would not count it.
  expect(server.asked()).toEqual([]);
});

test("reads what is near the screen again once the network is back", async () => {
  const { server, grid } = await openMovies();
  await grid.scrollTo(400);
  server.forget();

  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await grid.settled();
  expect(server.pages()).toEqual([10, 11]);
});

// A key with an empty array also matches those that have something in it.
test("keeps the lists of two filters apart", async () => {
  const { server, grid } = await openMovies();
  await grid.scrollTo(100);
  const crimes = all.filter((_, index) => index % 2 === 0);

  const release = server.hold();
  await grid.rerender({ genres: ["Crime"] });
  expect(grid.result.current.shown).toBeNull();
  await release();
  await waitFor(() => expect(grid.places()).toHaveLength(260));
  expect(grid.openAt()).toBe(0);
  expectInPlace(grid, crimes);
  await grid.scrollTo(200);
  server.forget();

  await grid.rerender({ genres: [] });
  expect(grid.places()).toHaveLength(520);
  expectInPlace(grid, all);
  await grid.settled();
  // From its top, whatever was on the screen of the other one.
  expect(server.pages()).toEqual([0]);
});

test("goes on in a list that another one was only about to replace", async () => {
  const { server, grid } = await openMovies();
  const release = server.hold();
  await grid.rerender({ genres: ["Crime"] });
  await grid.rerender({ genres: [] });
  expect(grid.places().slice(0, 36)).toEqual(all.slice(0, 36));
  await release();

  await grid.scrollTo(400);
  expect(screenAt(grid, 400)).toEqual(all.slice(400, 412));
  await grid.rerender({ jump: { letter: "N", serial: 1 } });
  await waitFor(() => expect(grid.openAt()).toBe(260));
});

test("tells an empty list from one that is on its way", async () => {
  const server = listServer(makeMovies());
  const release = server.hold();
  const grid = await renderGrid(server, { genres: ["War"] });
  expect(grid.result.current.isLoading).toBe(true);
  expect(grid.result.current.shown).toBeNull();

  await release();
  await waitFor(() => expect(grid.result.current.isLoading).toBe(false));
  expect(grid.result.current.shown?.places).toEqual([]);
});
