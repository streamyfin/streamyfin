import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { QueryClient } from "@tanstack/react-query";
import { makeItemsServer } from "@/test-utils/itemsServer";
import { nextStartIndex } from "@/utils/jellyfin/search";
import { fetchLibraryItems } from "./fetchLibraryItems";
import type { ItemsRequest } from "./libraryItemsQuery";
import { isLibraryTabCountQueryKey } from "./libraryTabs";

const LETTERS = "ABCDEFGHIJKL";

/**
 * Twelve movies, A to L. Every second one is a drama, every third one a crime
 * film, the rest comedies. Every fourth one is tagged "space".
 */
const movies = (): BaseItemDto[] =>
  [...LETTERS].map((Name, index) => ({
    Id: Name.toLowerCase(),
    Name,
    Genres: [
      ...(index % 2 === 0 ? ["Drama"] : []),
      ...(index % 3 === 0 ? ["Crime"] : []),
      ...(index % 2 && index % 3 ? ["Comedy"] : []),
    ],
    Tags: index % 4 === 0 ? ["space", "cult"] : ["cult"],
  }));

/** Comedies and dramas, or whatever `extra` picks. */
const list = (extra: Partial<ItemsRequest> = {}): ItemsRequest => ({
  userId: "user-1",
  parentId: "library-1",
  sortBy: ["SortName"],
  sortOrder: ["Ascending"],
  limit: 3,
  genres: ["Drama", "Comedy"],
  ...extra,
});

/** Dramas that are crime films too: A and G. */
const both = (extra: Partial<ItemsRequest> = {}) =>
  list({ genres: ["Drama", "Crime"], matchAll: ["genres"], ...extra });

/** Everything that is tagged "cult" and a drama: A, C, E, G, I and K. */
const cultDramas = (extra: Partial<ItemsRequest> = {}) =>
  list({
    genres: ["Drama"],
    tags: ["cult", "cult"],
    matchAll: ["tags"],
    ...extra,
  });

const setup = (library = movies()) => {
  const server = makeItemsServer(library);
  // No garbage collection timer: it keeps Jest from exiting.
  const client = new QueryClient({
    defaultOptions: {
      // As in the app, which tries every query again. A fetch inside of one
      // must not: the two would multiply.
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: 3, retryDelay: 0 },
    },
  });
  const read = (
    request: ItemsRequest,
    more: { options?: object; signal?: AbortSignal } = {},
  ) => fetchLibraryItems({ api: server.api, client, request, ...more });
  /** Every page of a list, read the way the grids read them. */
  const readAll = async (request: ItemsRequest) => {
    const pages = [await read({ ...request, startIndex: 0 })];
    let next = nextStartIndex(pages);
    while (next !== undefined) {
      pages.push(await read({ ...request, startIndex: next }));
      next = nextStartIndex(pages);
    }
    return pages;
  };
  return { server, client, library, read, readAll };
};

const names = (pages: { Items?: BaseItemDto[] }[]) =>
  pages.flatMap((page) => page.Items ?? []).map((item) => item.Name);

/** The requests that ask for the cards of a page of ids. */
const cardRequests = (server: ReturnType<typeof makeItemsServer>) =>
  server.seen.filter(({ params }) => params.has("ids"));

test.each([
  ["nothing has to match all", list()],
  [
    "one pick has to match all",
    list({ genres: ["Drama"], matchAll: ["genres"] }),
  ],
])("sends the request as it is where %s", async (_, request) => {
  const { server, read } = setup();
  const { matchAll: __, ...plain } = request;
  await getLibraryApi(server.api).getItems(plain);

  await read(request);

  const [direct, sent] = server.seen.map(({ params }) => params.toString());
  expect(sent).toBe(direct);
  expect(server.seen).toHaveLength(2);
});

describe("a list whose genres must all match", () => {
  test.each([
    ["Ascending", ["A", "C", "E", "G", "I", "K"]],
    ["Descending", ["K", "I", "G", "E", "C", "A"]],
  ] as const)(
    "has a total and pages that join up, %s",
    async (order, expected) => {
      const { readAll } = setup();
      const request = list({
        genres: ["Drama"],
        tags: ["cult", "cult"],
        matchAll: ["tags"],
        sortOrder: [order],
        limit: 4,
      });

      const pages = await readAll(request);

      expect(names(pages)).toEqual(expected);
      expect(
        pages.map(({ TotalRecordCount, StartIndex }) => [
          TotalRecordCount,
          StartIndex,
        ]),
      ).toEqual([
        [6, 0],
        [6, 4],
      ]);
    },
  );

  test("keeps to the name bounds", async () => {
    const { readAll } = setup();

    const pages = await readAll(
      cultDramas({ nameStartsWithOrGreater: "c", nameLessThan: "i" }),
    );

    expect(names(pages)).toEqual(["C", "E", "G"]);
    expect(pages[0].TotalRecordCount).toBe(3);
  });

  test("answers a limit of 0 with the total alone", async () => {
    const { server, read } = setup();

    expect(await read(both({ limit: 0 }))).toEqual({
      Items: [],
      TotalRecordCount: 2,
      StartIndex: 0,
    });
    expect(cardRequests(server)).toHaveLength(0);
  });

  test("answers no match with an empty list", async () => {
    const { server, read } = setup();

    const answer = await read(both({ genres: ["Comedy", "Crime"] }));

    expect(answer).toMatchObject({ Items: [], TotalRecordCount: 0 });
    // An empty list of ids would ask for the whole library.
    expect(cardRequests(server)).toHaveLength(0);
  });

  test("keeps one random order over its pages, and draws a new one from the top", async () => {
    const { readAll } = setup();
    const request = cultDramas({ sortBy: ["Random"], limit: 2 });

    const first = names(await readAll(request));
    const second = names(await readAll(request));

    expect([...first].sort()).toEqual(["A", "C", "E", "G", "I", "K"]);
    expect([...second].sort()).toEqual([...first].sort());
    expect(second).not.toEqual(first);
  });

  test("matches genres and tags together", async () => {
    const { server, read } = setup();

    const answer = await read(
      list({
        genres: ["Drama", "Crime"],
        tags: ["space", "cult", "cult"],
        matchAll: ["genres", "tags"],
      }),
    );

    expect(names([answer])).toEqual(["A"]);
    // As many requests as the longer list, the shorter one repeating its last.
    expect(
      server.seen
        .slice(0, -1)
        .map(({ params }) => [params.getAll("genres"), params.getAll("tags")]),
    ).toEqual([
      [["Drama"], ["space"]],
      [["Crime"], ["cult"]],
      [["Crime"], ["cult"]],
    ]);
  });

  test("leaves a list that may match any whole in every request", async () => {
    const { server, read } = setup();

    const answer = await read(both({ tags: ["space", "cult"] }));

    expect(names([answer])).toEqual(["A", "G"]);
    for (const { params } of server.seen.slice(0, -1)) {
      expect(params.getAll("tags")).toEqual(["space", "cult"]);
    }
  });

  test("asks for ids with the whole filter, then for the cards of one page", async () => {
    const { server, read } = setup();

    await read(
      both({
        startIndex: 0,
        years: [],
        fields: ["SortName"],
        enableImageTypes: ["Primary"],
        imageTypeLimit: 1,
      }),
      { options: { params: { audioLanguages: "jpn" } } },
    );

    const [...sent] = server.seen.map(({ params }) => params);
    const cards = sent.pop()!;
    for (const params of sent) {
      expect(Object.fromEntries(params)).toEqual({
        userId: "user-1",
        parentId: "library-1",
        sortBy: "SortName",
        sortOrder: "Ascending",
        genres: expect.any(String),
        audioLanguages: "jpn",
        enableImages: "false",
        enableUserData: "false",
        enableTotalRecordCount: "false",
      });
    }
    expect(cards.getAll("ids")).toEqual(["a", "g"]);
    expect(Object.fromEntries(cards)).toEqual({
      userId: "user-1",
      ids: expect.any(String),
      fields: "SortName",
      enableImageTypes: "Primary",
      imageTypeLimit: "1",
      enableTotalRecordCount: "false",
    });
  });

  test("fails when one of its requests does, and works when asked again", async () => {
    const { server, read } = setup();
    server.failOnce((params) => params.get("genres") === "Crime");

    await expect(read(both())).rejects.toThrow("503");

    expect(names([await read(both())])).toEqual(["A", "G"]);
  });

  // The next page starts after the items loaded, so an item missing from a page
  // must leave the ids too, or the next one repeats the page's last item.
  test("goes on without repeating when an item was deleted meanwhile", async () => {
    const { library, read } = setup();
    const request = cultDramas({ limit: 2 });
    const pages = [await read({ ...request, startIndex: 0 })];
    library.splice(
      library.findIndex((item) => item.Name === "E"),
      1,
    );

    let next = nextStartIndex(pages);
    while (next !== undefined) {
      pages.push(await read({ ...request, startIndex: next }));
      next = nextStartIndex(pages);
    }

    expect(names(pages)).toEqual(["A", "C", "G", "I", "K"]);
    expect(pages.at(-1)?.TotalRecordCount).toBe(5);
  });

  test("reads the ids again for a later page once the library was refreshed", async () => {
    const { client, library, read } = setup();
    const request = cultDramas({ limit: 2 });
    await read({ ...request, startIndex: 0 });
    library.unshift({
      Id: "0",
      Name: "0",
      Genres: ["Drama"],
      Tags: ["cult"],
    });
    // Without a refresh the list goes on as it was read.
    expect(names([await read({ ...request, startIndex: 2 })])).toEqual([
      "E",
      "G",
    ]);

    await client.invalidateQueries({ queryKey: ["library-items"] });

    expect(names([await read({ ...request, startIndex: 2 })])).toEqual([
      "C",
      "E",
    ]);
  });

  test("keeps reading the ids when the page that asked first is given up", async () => {
    const { server, client, read } = setup();
    const release = server.hold();
    const controller = new AbortController();
    const page = read(both(), { signal: controller.signal });
    const rejected = expect(page).rejects.toThrow("canceled");
    await new Promise((resolve) => setTimeout(resolve, 0));

    controller.abort();
    release();
    await rejected;

    expect(server.seen.slice(0, 2).map(({ aborted }) => aborted)).toEqual([
      false,
      false,
    ]);
    const [ids] = client.getQueryCache().getAll();
    expect(ids.state.data).toEqual(["a", "g"]);
    // The grid must not take the ids for one of its pages.
    expect(isLibraryTabCountQueryKey(ids.queryKey)).toBe(true);
  });
});
