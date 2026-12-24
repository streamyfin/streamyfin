import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { QueryClient } from "@tanstack/react-query";
import { MATCH_ALL_SCAN_PAGE_SIZE } from "@/constants/Library";
import { PLAY_QUEUE_MAX_ITEMS } from "@/constants/Playback";
import { makeItemsServer } from "@/test-utils/itemsServer";
import {
  alphabetJumpParams,
  beforeLetterParams,
} from "@/utils/jellyfin/alphabetJump";
import {
  countQuery,
  fetchItemsPage,
  fetchQueueItems,
  type ItemsPage,
  itemCountTerms,
  type ListStart,
  pickCountQuery,
} from "./itemsPage";
import {
  buildLibraryItemsQuery,
  type ItemsRequest,
  type LibraryItemsFilter,
  matchAllLists,
} from "./libraryItemsQuery";

type Server = ReturnType<typeof makeItemsServer>;

const PAGE_SIZE = 36;

/** `count` movies in name order, each described by its place in the list. */
const movies = (
  count: number,
  describe: (index: number) => Partial<BaseItemDto>,
): BaseItemDto[] =>
  Array.from({ length: count }, (_, index) => ({
    Id: `movie-${index}`,
    Name: `Movie ${String(index).padStart(5, "0")}`,
    Type: "Movie",
    MediaSources: [{ Id: `source-${index}` }],
    ...describe(index),
  }));

const everyNth = (index: number, picks: Record<string, number>) =>
  Object.keys(picks).filter((name) => index % picks[name] === 0);

const filter = (
  selection: Partial<LibraryItemsFilter> = {},
): LibraryItemsFilter => ({
  userId: "user-1",
  libraryId: "library-1",
  collectionType: "movies",
  sortBy: "SortName",
  sortOrder: "Ascending",
  filterBy: [],
  genres: [],
  officialRatings: [],
  years: [],
  tags: [],
  ...selection,
});

/** The filter of a page whose control says "match all" for both lists. */
const matchingAll = (selection: Partial<LibraryItemsFilter>) => {
  const picked = filter(selection);
  return { ...picked, matchAll: matchAllLists(["genres", "tags"], picked) };
};

const gridRequest = (selection: LibraryItemsFilter): ItemsRequest => ({
  ...buildLibraryItemsQuery(selection),
  limit: PAGE_SIZE,
  fields: ["PrimaryImageAspectRatio"],
});

let client: QueryClient;
beforeEach(() => {
  // No garbage collection timer nor retry: either keeps Jest from exiting.
  client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
});

const readPage = (
  { api }: Server,
  request: ItemsRequest,
  previous?: ItemsPage,
) => fetchItemsPage({ api, client, request, cursor: previous?.next });

/** Every page of a list, the way a user who scrolls to its end loads them. */
const readList = async (server: Server, request: ItemsRequest) => {
  const pages = [await readPage(server, request)];
  while (pages[pages.length - 1].next) {
    pages.push(await readPage(server, request, pages[pages.length - 1]));
  }
  return pages;
};

/** Lets a request nobody waits for yet, the page read ahead, reach the server. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const ids = (...pages: ItemsPage[]) =>
  pages.flatMap((page) => page.Items.map((item) => item.Id));

const idsOf = (
  library: BaseItemDto[],
  keep: (item: BaseItemDto, index: number) => boolean,
) => library.filter(keep).map((item) => item.Id);

describe("a list the server answers by itself", () => {
  test.each([
    ["no genre", []],
    ["one genre", ["Drama"]],
  ])("asks for %s the same way whatever the mode", async (_name, genres) => {
    const server = makeItemsServer(movies(3, () => ({ Genres: ["Drama"] })));

    const page = await readPage(server, gridRequest(matchingAll({ genres })));

    expect(ids(page)).toEqual(["movie-0", "movie-1", "movie-2"]);
    expect(server.counts()).toHaveLength(0);
    expect(server.lists()).toHaveLength(1);
    const { params } = server.seen[0];
    expect(params.getAll("genres")).toEqual(genres);
    expect(params.get("limit")).toBe(String(PAGE_SIZE));
    expect(params.getAll("fields")).toEqual(["PrimaryImageAspectRatio"]);
  });

  test("sends every pick when any of them may match", async () => {
    const library = movies(4, (index) => ({
      Genres: [["Drama"], ["Crime"], ["Comedy"], ["Drama", "Crime"]][index],
    }));
    const server = makeItemsServer(library);

    const page = await readPage(
      server,
      gridRequest(filter({ genres: ["Drama", "Crime"] })),
    );

    expect(ids(page)).toEqual(["movie-0", "movie-1", "movie-3"]);
    expect(server.counts()).toHaveLength(0);
    expect(server.seen[0].params.getAll("genres")).toEqual(["Drama", "Crime"]);
  });

  test("counts the whole list once, on its first page", async () => {
    const library = movies(80, () => ({}));
    const server = makeItemsServer(library);

    const pages = await readList(server, gridRequest(filter()));

    expect(ids(...pages)).toEqual(idsOf(library, () => true));
    expect(server.seen.map(({ params }) => params.get("startIndex"))).toEqual([
      "0",
      "36",
      "72",
    ]);
    expect(
      server.seen.map(({ params }) => params.get("enableTotalRecordCount")),
    ).toEqual(["true", "false", "false"]);
  });

  // The server drops an item it cannot read after it cut the page. Going by
  // the number of items received asked for the tail of that page again.
  test("lists every item once when a page comes back short", async () => {
    const library = movies(80, () => ({}));
    const server = makeItemsServer(library, { unreadable: ["movie-3"] });

    const pages = await readList(server, gridRequest(filter()));

    expect(ids(...pages)).toEqual(idsOf(library, ({ Id }) => Id !== "movie-3"));
  });

  test("goes on after the last item it was sent when a page is too long", async () => {
    const library = movies(80, () => ({}));
    const server = makeItemsServer(library, { pageSize: 50 });

    const pages = await readList(server, gridRequest(filter()));

    expect(ids(...pages)).toEqual(idsOf(library, () => true));
    expect(server.seen.map(({ params }) => params.get("startIndex"))).toEqual([
      "0",
      "50",
    ]);
  });

  test("ends an empty list after one request", async () => {
    const server = makeItemsServer([]);

    expect(await readPage(server, gridRequest(filter()))).toEqual({
      Items: [],
    });
    expect(server.seen).toHaveLength(1);
  });
});

describe("a list whose picks must all match", () => {
  test.each([
    ["two genres", ["Drama", "Crime"]],
    ["three genres", ["Drama", "Crime", "War"]],
  ])("shows only the items that have %s", async (_name, genres) => {
    const library = movies(700, (index) => ({
      Genres: everyNth(index, { Drama: 2, Crime: 3, War: 5 }),
    }));
    const server = makeItemsServer(library);

    const pages = await readList(server, gridRequest(matchingAll({ genres })));

    expect(ids(...pages)).toEqual(
      idsOf(library, ({ Genres }) => genres.every((g) => Genres?.includes(g))),
    );
  });

  test("asks how many items each pick has, then reads the smallest set", async () => {
    const library = movies(700, (index) => ({
      Genres: everyNth(index, { Drama: 1, Crime: 3, War: 2 }),
      ProductionYear: 1999,
    }));
    const server = makeItemsServer(library);

    await readList(
      server,
      gridRequest(
        matchingAll({ genres: ["Drama", "Crime", "War"], years: ["1999"] }),
      ),
    );

    expect(
      server.counts().map(({ params }) => params.getAll("genres")),
    ).toEqual([["Drama"], ["Crime"], ["War"]]);
    for (const { params } of server.counts()) {
      expect(params.get("enableTotalRecordCount")).toBe("true");
      // The rest of the page's filter applies to the count.
      expect(params.getAll("years")).toEqual(["1999"]);
      expect(params.get("parentId")).toBe("library-1");
      expect(params.has("sortBy")).toBe(false);
    }
    // 234 items hold the rarest genre: two pages of the server.
    expect(
      server
        .lists()
        .map(({ params }) => [
          params.getAll("genres"),
          params.get("startIndex"),
          params.get("limit"),
          params.get("enableTotalRecordCount"),
        ]),
    ).toEqual([
      [["Crime"], "0", String(MATCH_ALL_SCAN_PAGE_SIZE), "true"],
      [["Crime"], "200", String(MATCH_ALL_SCAN_PAGE_SIZE), "false"],
    ]);
  });

  test("combines genres that must all match with tags that must all match", async () => {
    const library = movies(600, (index) => ({
      Genres: everyNth(index, { Drama: 1, Crime: 2 }),
      Tags: everyNth(index, { heist: 3, noir: 5 }),
    }));
    const server = makeItemsServer(library);
    const selection = { genres: ["Drama", "Crime"], tags: ["heist", "noir"] };

    const pages = await readList(server, gridRequest(matchingAll(selection)));

    expect(ids(...pages)).toEqual(
      idsOf(library, (_, index) => index % 30 === 0),
    );
    const { params } = server.lists()[0];
    expect(params.getAll("genres")).toEqual(["Crime"]);
    expect(params.getAll("tags")).toEqual(["noir"]);
    expect(params.getAll("fields")).toEqual([
      "PrimaryImageAspectRatio",
      "Genres",
      "Tags",
    ]);
  });

  // Genres are most of a page's bytes.
  test("leaves tags that any may match to the server", async () => {
    const library = movies(60, (index) => ({
      Genres: ["Drama"],
      Tags: everyNth(index, { heist: 2, noir: 3, spy: 5 }),
    }));
    const server = makeItemsServer(library);
    const selection = filter({
      genres: ["Drama", "Crime"],
      tags: ["heist", "noir"],
    });

    const pages = await readList(
      server,
      gridRequest({ ...selection, matchAll: ["tags"] }),
    );

    expect(ids(...pages)).toEqual(
      idsOf(library, (_, index) => index % 6 === 0),
    );
    const { params } = server.lists()[0];
    expect(params.getAll("genres")).toEqual(["Drama", "Crime"]);
    expect(params.getAll("fields")).toEqual([
      "PrimaryImageAspectRatio",
      "Tags",
    ]);
  });

  test.each([
    ["case", "Science Fiction", "science fiction"],
    ["diacritics", "Comédie", "Comedie"],
    ["an accent in two characters", "Comédie", "Come\u0301die"],
    ["a letter with a stroke", "Smørrebrød", "Smorrebrod"],
    ["punctuation", "Sci-Fi", "Sci Fi"],
  ])("compares names as the server does, ignoring %s", async (_, pick, own) => {
    const server = makeItemsServer(
      movies(3, () => ({ Genres: ["Drama", own] })),
    );
    // The pick is left to the app: the server is asked for the rarer one.
    client.setQueryData(
      pickCountQuery(
        { api: server.api, request: gridRequest(filter()) },
        "genres",
        pick,
      ).queryKey,
      9,
    );

    const page = await readPage(
      server,
      gridRequest(matchingAll({ genres: ["Drama", pick] })),
    );

    expect(server.lists()[0].params.getAll("genres")).toEqual(["Drama"]);
    expect(ids(page)).toEqual(["movie-0", "movie-1", "movie-2"]);
  });

  test("tells names in another script apart", async () => {
    const server = makeItemsServer(
      movies(2, (index) => ({
        Genres: ["动作", index === 0 ? "冒险" : "喜剧"],
      })),
    );

    const pages = await readList(
      server,
      gridRequest(matchingAll({ genres: ["动作", "冒险"] })),
    );

    expect(ids(...pages)).toEqual(["movie-0"]);
  });

  test("shows nothing at once when a pick has no items", async () => {
    const server = makeItemsServer(
      movies(500, () => ({ Genres: ["Drama", "Crime"] })),
    );

    const page = await readPage(
      server,
      gridRequest(matchingAll({ genres: ["Drama", "Crime", "Western"] })),
    );

    expect(page).toEqual({ Items: [] });
    expect(server.lists()).toHaveLength(0);
  });

  test("reads on past pages with no match, and shows the first one it finds", async () => {
    const library = movies(1100, (index) => ({
      Genres: index === 750 ? ["Drama", "Crime"] : ["Drama"],
    }));
    library.push(
      ...movies(1200, () => ({ Genres: ["Crime"], Name: "Not a drama" })),
    );
    const server = makeItemsServer(library);

    const page = await readPage(
      server,
      gridRequest(matchingAll({ genres: ["Drama", "Crime"] })),
    );

    expect(ids(page)).toEqual(["movie-750"]);
    await settle();
    // The page with the match, and the one read ahead.
    expect(
      server.lists().map(({ params }) => params.get("startIndex")),
    ).toEqual(["0", "200", "400", "600", "800"]);
  });

  test("ends without a match when nothing has every pick", async () => {
    const server = makeItemsServer(
      movies(900, (index) => ({ Genres: [index % 2 ? "Drama" : "Crime"] })),
    );

    const page = await readPage(
      server,
      gridRequest(matchingAll({ genres: ["Drama", "Crime"] })),
    );

    expect(page).toEqual({ Items: [] });
    expect(server.lists()).toHaveLength(3);
  });

  test("reads one page ahead and waits for the list to ask for more", async () => {
    const server = makeItemsServer(
      movies(1000, () => ({ Genres: ["Drama", "Crime"] })),
    );
    const request = gridRequest(matchingAll({ genres: ["Drama", "Crime"] }));

    const first = await readPage(server, request);
    await settle();
    expect(server.lists()).toHaveLength(2);

    const second = await readPage(server, request, first);
    await settle();
    expect(server.lists()).toHaveLength(3);
    expect(ids(first, second)).toHaveLength(400);
    expect(new Set(ids(first, second)).size).toBe(400);
  });

  test("asks again for the page ahead when it failed", async () => {
    const library = movies(300, () => ({ Genres: ["Drama", "Crime"] }));
    const server = makeItemsServer(library);
    const request = gridRequest(matchingAll({ genres: ["Drama", "Crime"] }));
    server.api.mock.onGet(/startIndex=200/).replyOnce(503);

    const pages = await readList(server, request);

    expect(ids(...pages)).toEqual(idsOf(library, () => true));
  });

  test("lists every match once when a page comes back short", async () => {
    const library = movies(500, () => ({ Genres: ["Drama", "Crime"] }));
    const unreadable = ["movie-3", "movie-250"];
    const server = makeItemsServer(library, { unreadable });

    const pages = await readList(
      server,
      gridRequest(matchingAll({ genres: ["Drama", "Crime"] })),
    );

    expect(ids(...pages)).toEqual(
      idsOf(library, ({ Id }) => !unreadable.includes(Id ?? "")),
    );
  });

  // The pick sent decides what an offset means: another one halfway down the
  // list would skip some items and repeat others.
  test("keeps reading the same set when the counts change", async () => {
    const library = movies(900, (index) => ({
      Genres: everyNth(index, { Drama: 1, Crime: 2 }),
    }));
    const server = makeItemsServer(library);
    const request = gridRequest(matchingAll({ genres: ["Drama", "Crime"] }));

    const first = await readPage(server, request);
    client.setQueryData(
      pickCountQuery({ api: server.api, request }, "genres", "Drama").queryKey,
      1,
    );
    await readPage(server, request, first);
    await settle();

    expect(server.lists().map(({ params }) => params.getAll("genres"))).toEqual(
      [["Crime"], ["Crime"], ["Crime"]],
    );
  });

  test("starts at a letter, for the counts as well", async () => {
    const library = movies(50, (index) => ({
      Name: `${index < 25 ? "Alien" : "Matrix"} ${String(index).padStart(2, "0")}`,
      Genres: everyNth(index, { Drama: 1, Crime: 2 }),
    }));
    const server = makeItemsServer(library);

    const pages = await readList(server, {
      ...gridRequest(matchingAll({ genres: ["Drama", "Crime"] })),
      ...alphabetJumpParams("M", false),
    });

    expect(ids(...pages)).toEqual(
      idsOf(library, (_, index) => index >= 25 && index % 2 === 0),
    );
    for (const { params } of server.seen) {
      expect(params.get("nameStartsWithOrGreater")).toBe("M");
    }
  });

  // A new order on every request: read page by page, a random list misses
  // some items and repeats others.
  test("draws a random order from the whole list", async () => {
    const library = movies(700, (index) => ({
      Genres: everyNth(index, { Drama: 1, Crime: 2 }),
    }));
    const server = makeItemsServer(library);

    const page = await readPage(
      server,
      gridRequest(
        matchingAll({ genres: ["Drama", "Crime"], sortBy: "Random" }),
      ),
    );

    const expected = idsOf(library, (_, index) => index % 2 === 0);
    expect(page.next).toBeUndefined();
    expect(ids(page)).not.toEqual(expected);
    expect(ids(page).sort()).toEqual(expected.sort());
    for (const { params } of server.lists()) {
      expect(params.get("sortBy")).toBe("SortName");
    }
  });

  // What the filter sheet starts when a pick is ticked.
  test("does not ask again for a count that was fetched ahead", async () => {
    const server = makeItemsServer(
      movies(5, () => ({ Genres: ["Drama", "Crime"] })),
    );
    // The list still has the picks from before the sheet opened, and its own
    // sort and page size, none of which a count depends on.
    const before = gridRequest(filter({ genres: ["War"], sortBy: "Random" }));
    for (const pick of ["Drama", "Crime"]) {
      await client.prefetchQuery(
        pickCountQuery({ api: server.api, request: before }, "genres", pick),
      );
    }

    await readPage(
      server,
      gridRequest(matchingAll({ genres: ["Drama", "Crime"] })),
    );

    expect(server.counts()).toHaveLength(2);
  });

  test("cancels the counts it is waiting for", async () => {
    const server = makeItemsServer(
      movies(5, () => ({ Genres: ["Drama", "Crime"] })),
    );
    server.hold();
    const controller = new AbortController();
    const page = fetchItemsPage({
      api: server.api,
      client,
      request: gridRequest(matchingAll({ genres: ["Drama", "Crime"] })),
      signal: controller.signal,
    });
    const settled = expect(page).rejects.toThrow();
    await settle();

    controller.abort();
    await settled;

    expect(server.seen.map(({ aborted }) => aborted)).toEqual([true, true]);
  });
});

describe("the play queue", () => {
  const library = movies(700, (index) => ({
    Genres: everyNth(index, { Drama: 1, Crime: 2 }),
    Tags: everyNth(index, { heist: 1, noir: 3 }),
  }));
  const selection = matchingAll({
    genres: ["Drama", "Crime"],
    tags: ["heist", "noir"],
  });

  const readQueue = (
    server: Server,
    { shuffle, of = selection }: { shuffle: boolean; of?: LibraryItemsFilter },
  ) => fetchQueueItems({ api: server.api, client, filter: of, shuffle });

  const gridIds = async (of: LibraryItemsFilter = selection) =>
    ids(...(await readList(makeItemsServer(library), gridRequest(of))));

  test("holds the first items of the grid, in its order", async () => {
    const server = makeItemsServer(library);

    const queue = await readQueue(server, { shuffle: false });

    expect(queue).toHaveLength(PLAY_QUEUE_MAX_ITEMS);
    expect(queue.map((item) => item.Id)).toEqual(
      (await gridIds()).slice(0, PLAY_QUEUE_MAX_ITEMS),
    );
  });

  test("follows a descending grid", async () => {
    const descending: LibraryItemsFilter = {
      ...selection,
      sortOrder: "Descending",
    };

    const queue = await readQueue(makeItemsServer(library), {
      shuffle: false,
      of: descending,
    });

    expect(queue.map((item) => item.Id)).toEqual(
      (await gridIds(descending)).slice(0, PLAY_QUEUE_MAX_ITEMS),
    );
  });

  test("shuffles items from the whole grid and no others", async () => {
    const queue = await readQueue(makeItemsServer(library), { shuffle: true });

    const queued = queue.map((item) => item.Id);
    const shown = await gridIds();
    expect(new Set(queued).size).toBe(PLAY_QUEUE_MAX_ITEMS);
    expect(shown).toEqual(expect.arrayContaining(queued));
    expect(queued).not.toEqual(shown.slice(0, PLAY_QUEUE_MAX_ITEMS));
  });

  // They are the expensive part of an item, and a scan reads thousands.
  test("asks for the media sources of the queued items only", async () => {
    const server = makeItemsServer(library);

    const queue = await readQueue(server, { shuffle: false });

    expect(queue.every((item) => item.MediaSources?.length === 1)).toBe(true);
    const withSources = server.seen.filter(({ params }) =>
      params.getAll("fields").includes("MediaSources"),
    );
    expect(withSources).toHaveLength(1);
    expect(withSources[0].params.getAll("ids")).toEqual(
      queue.map((item) => item.Id),
    );
  });

  test("leaves no page read ahead running once the queue is full", async () => {
    const server = makeItemsServer(
      movies(700, () => ({ Genres: ["Drama", "Crime"] })),
    );
    server.hold((params) => params.get("startIndex") === "200");

    const queue = await readQueue(server, {
      shuffle: false,
      of: matchingAll({ genres: ["Drama", "Crime"] }),
    });

    expect(queue).toHaveLength(PLAY_QUEUE_MAX_ITEMS);
    await settle();
    const ahead = server
      .lists()
      .filter(({ params }) => params.get("startIndex") === "200");
    expect(ahead.every(({ aborted }) => aborted)).toBe(true);
  });

  test("is empty when nothing has every pick", async () => {
    const server = makeItemsServer(library);

    const queue = await readQueue(server, {
      shuffle: false,
      of: matchingAll({ genres: ["Drama", "Western"] }),
    });

    expect(queue).toEqual([]);
    expect(server.lists()).toHaveLength(0);
  });

  test("takes one request when the server can answer it by itself", async () => {
    const server = makeItemsServer(library);

    const queue = await readQueue(server, {
      shuffle: true,
      of: filter({ genres: ["Crime"] }),
    });

    expect(queue).toHaveLength(PLAY_QUEUE_MAX_ITEMS);
    expect(server.seen).toHaveLength(1);
    expect(server.seen[0].params.get("sortBy")).toBe("Random");
  });
});

describe("a list read from a place in it", () => {
  /** Ten titles for each letter, the odd ones without the second genre. */
  const byLetter = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].flatMap((letter) =>
    Array.from({ length: 10 }, (_, index) => ({
      Id: `${letter}${index}`,
      Name: `${letter}${index}`,
      Genres: index % 2 === 0 ? ["Drama", "Crime"] : ["Drama"],
    })),
  );
  const ids = (pages: ItemsPage[]) =>
    pages.flatMap(({ Items }) => Items.map(({ Id }) => Id));

  const readFrom = async (
    server: Server,
    request: ItemsRequest,
    start: ListStart,
    backwards: boolean,
  ) => {
    const pages: ItemsPage[] = [];
    do {
      pages.push(
        await fetchItemsPage({
          api: server.api,
          client,
          request,
          start,
          backwards,
          cursor: pages.at(-1)?.next,
        }),
      );
    } while (pages.at(-1)?.next);
    // The nearest page comes first when it is read backwards.
    return ids(backwards ? pages.reverse() : pages);
  };

  test.each([
    ["any item", { index: 100 }, 100],
    ["the first item", { index: 0 }, 0],
    ["a letter", { before: beforeLetterParams("N", false) }, 130],
    ["the first letter", { before: beforeLetterParams("#", false) }, 0],
  ])("reads both ways from %s", async (_where, start, index) => {
    const server = makeItemsServer(byLetter);
    const request = gridRequest(filter());
    const whole = byLetter.map(({ Id }) => Id);

    expect(await readFrom(server, request, start, false)).toEqual(
      whole.slice(index),
    );
    expect(await readFrom(server, request, start, true)).toEqual(
      whole.slice(0, index),
    );
  });

  test("reads both ways from a letter when all picks must match", async () => {
    const server = makeItemsServer(byLetter);
    const request = gridRequest(matchingAll({ genres: ["Drama", "Crime"] }));
    const start = { before: beforeLetterParams("N", false) };
    const matches = byLetter
      .filter(({ Genres }) => Genres.includes("Crime"))
      .map(({ Id }) => Id);

    expect(await readFrom(server, request, start, false)).toEqual(
      matches.slice(65),
    );
    expect(await readFrom(server, request, start, true)).toEqual(
      matches.slice(0, 65),
    );
  });

  test.each([
    [{ genres: ["Drama", "Crime"] }],
    [{ genres: ["Drama", "Crime", "War"] }],
    [{ genres: ["Drama", "Crime"], tags: ["Oscar", "Noir"] }],
  ])("adds up the counts to what matches %j", async (picks) => {
    const library = movies(300, (index) => ({
      Genres: everyNth(index, { Drama: 2, Crime: 3, War: 5 }),
      Tags: everyNth(index, { Oscar: 1, Noir: 7 }),
    }));
    const server = makeItemsServer(library);
    const request = gridRequest(matchingAll(picks));

    const counts = await Promise.all(
      itemCountTerms(request).map(async (term) => {
        const query = countQuery({ api: server.api, request: term.request });
        return term.sign * (await client.fetchQuery(query));
      }),
    );

    expect(counts.reduce((sum, count) => sum + count)).toBe(
      ids(await readList(server, request)).length,
    );
  });
});
