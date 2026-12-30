import {
  ItemFilter,
  ItemSortBy,
  SortOrder,
} from "@jellyfin/sdk/lib/generated-client/models";
import { writeToLog } from "@/utils/log";
// The app installs api.pluginGet, which custom endpoints go through, at launch.
import "@/augmentations/api";
import { makeApi } from "@/test-utils/jellyfinApi";
import type { HomeSection } from "@/utils/atoms/settings";
import { redactCredentials } from "@/utils/redactCredentials";
import {
  fetchCustomHomeSection,
  homeSectionPageSize,
  homeSectionSkeletonRatio,
  resetLoggedHomeSections,
  servedHomeSections,
} from "./customHomeSection";

const mockWriteToLog = jest.mocked(writeToLog);

const LIBRARY_ID = "f137a2dd21bbc1b99aa5c0f6bf02a805";
const DASHED_LIBRARY_ID = "f137a2dd-21bb-c1b9-9aa5-c0f6bf02a805";
const LIBRARY_ITEMS = [
  { Id: "9d7ad6afe9afa2dab1a2f6e00ad28fa6", Name: "Arrival" },
];
// What the server answers when no library narrows the request.
const EVERY_LIBRARY_ITEMS = [
  ...LIBRARY_ITEMS,
  { Id: "a656b907eb3a73532e40e44b968d0225", Name: "Severance" },
];

// What Jellyfin answers an id parameter it cannot bind as a GUID with, the
// body Sentry REACT-NATIVE-1M recorded.
const VALIDATION_PROBLEM = {
  type: "https://tools.ietf.org/html/rfc9110#section-15.5.1",
  title: "One or more validation errors occurred.",
  status: 400,
  errors: { parentId: ["The value is not valid."] },
};

// The library's id in each form Jellyfin 12.2.0 answered with its items.
const LIBRARY_ID_FORMS = [
  LIBRARY_ID,
  DASHED_LIBRARY_ID,
  `{${DASHED_LIBRARY_ID}}`,
  `(${DASHED_LIBRARY_ID})`,
];

/**
 * A server binding parentId the way Jellyfin 12.2.0 does, from the url as
 * axios sends it: the first value sent under that name, whatever the name's
 * case. A blank one is no library, the library's id is read in any of its
 * forms, and anything else is a 400.
 */
const homeServer = () => {
  const api = makeApi();
  api.mock.onGet().reply((config) => {
    const url = new URL(api.axiosInstance.getUri(config));
    if (
      !/\/(Items|Items\/Latest|Shows\/(NextUp|Upcoming))$/.test(url.pathname)
    ) {
      return [404];
    }
    // The latest items are answered as they are, the others in a page.
    const answer = (items: typeof LIBRARY_ITEMS) =>
      url.pathname.endsWith("/Latest") ? items : { Items: items };

    const parentId = [...url.searchParams]
      .find(([name]) => name.toLowerCase() === "parentid")?.[1]
      .trim()
      .toLowerCase();
    if (!parentId) return [200, answer(EVERY_LIBRARY_ITEMS)];
    if (LIBRARY_ID_FORMS.includes(parentId)) {
      return [200, answer(LIBRARY_ITEMS)];
    }
    return [400, VALIDATION_PROBLEM];
  });
  return api;
};

const fetchPage = (
  api: ReturnType<typeof makeApi>,
  section: HomeSection,
  index = 0,
  userId = "user-1",
) =>
  fetchCustomHomeSection(api, {
    section,
    index,
    userId,
    pageParam: 0,
    pageSize: 10,
  });

const customSection = (
  endpoint: string,
  query?: Record<string, string | null>,
): HomeSection => ({ custom: { endpoint, query } });

beforeEach(() => {
  resetLoggedHomeSections();
});

describe("an items section", () => {
  test("asks for the items of the library it names", async () => {
    const api = homeServer();

    await expect(
      fetchPage(api, { items: { parentId: LIBRARY_ID } }),
    ).resolves.toEqual(LIBRARY_ITEMS);
    expect(api.mock.history.get[0].url).toContain(`parentId=${LIBRARY_ID}`);
  });

  // Jellyfin binds an id the way .NET's Guid.TryParse reads one.
  test("asks for the library when its id is dashed, bracketed or padded", async () => {
    for (const parentId of [
      DASHED_LIBRARY_ID,
      `{${DASHED_LIBRARY_ID}}`,
      `(${DASHED_LIBRARY_ID})`,
      ` ${LIBRARY_ID} `,
      LIBRARY_ID.toUpperCase(),
    ]) {
      await expect(
        fetchPage(homeServer(), { items: { parentId } }),
      ).resolves.toEqual(LIBRARY_ITEMS);
    }
    expect(mockWriteToLog).not.toHaveBeenCalled();
  });

  test("asks for every library when it names none", async () => {
    const api = homeServer();

    await expect(fetchPage(api, { items: {} })).resolves.toEqual(
      EVERY_LIBRARY_ITEMS,
    );
    expect(api.mock.history.get[0].url).not.toContain("parentId");
  });

  // What `parentId:`, `parentId: ""` and a parentId of spaces read as. The SDK
  // drops the first and sends the others, which Jellyfin binds as no library.
  test("still asks for every library when its parentId is blank", async () => {
    for (const parentId of [null, "", "  "]) {
      const api = homeServer();

      await expect(
        fetchPage(api, { items: { parentId: parentId as string } }),
      ).resolves.toEqual(EVERY_LIBRARY_ITEMS);
      expect(api.mock.history.get).toHaveLength(1);
    }
    expect(mockWriteToLog).not.toHaveBeenCalled();
  });

  const orderAskedFor = async (items: HomeSection["items"]) => {
    const api = homeServer();
    await fetchPage(api, { items });
    const { searchParams } = new URL(api.mock.history.get[0].url ?? "");
    return [searchParams.getAll("sortBy"), searchParams.getAll("sortOrder")];
  };

  // Jellyfin sorts by name on its own: every first episode, then every second.
  test("puts the last watched first in a row of what was started", async () => {
    await expect(
      orderAskedFor({ filters: [ItemFilter.IsResumable] }),
    ).resolves.toEqual([["DatePlayed"], ["Descending"]]);
    await expect(
      orderAskedFor({ filters: [ItemFilter.IsResumable], sortBy: [] }),
    ).resolves.toEqual([["DatePlayed"], ["Descending"]]);
  });

  test("keeps the order the layout asks for", async () => {
    await expect(
      orderAskedFor({
        filters: [ItemFilter.IsResumable],
        sortBy: [ItemSortBy.DateCreated],
        sortOrder: [SortOrder.Ascending],
      }),
    ).resolves.toEqual([["DateCreated"], ["Ascending"]]);
    await expect(
      orderAskedFor({
        filters: [ItemFilter.IsResumable],
        sortOrder: [SortOrder.Ascending],
      }),
    ).resolves.toEqual([["DatePlayed"], ["Ascending"]]);
    await expect(
      orderAskedFor({ filters: [ItemFilter.IsFavorite] }),
    ).resolves.toEqual([[], []]);
  });

  // Sentry REACT-NATIVE-1M: the parentId is whatever the admin typed in the
  // plugin, and Jellyfin refuses anything that is not a GUID with a 400. The
  // phone home then also waited forever on its first two sections.
  test("asks for nothing when its library is not an id", async () => {
    const api = homeServer();

    await expect(
      fetchPage(api, { items: { parentId: "Movies" } }),
    ).resolves.toEqual([]);
    expect(api.mock.history.get).toHaveLength(0);
  });

  test("logs which section was left empty and what its parentId looked like", async () => {
    await fetchPage(homeServer(), { items: { parentId: "Movies" } }, 2);

    expect(mockWriteToLog).toHaveBeenCalledTimes(1);
    const [level, message] = mockWriteToLog.mock.calls[0];
    expect(level).toBe("WARN");
    expect(message).toContain("home section 3");
    expect(message).toContain("string of length 6");
    // The value came from the admin's settings.
    expect(message).not.toContain("Movies");
  });

  test("logs a section once however often the home refreshes", async () => {
    const api = homeServer();

    await fetchPage(api, { items: { parentId: "Shows" } }, 4);
    await fetchPage(api, { items: { parentId: "Shows" } }, 4);

    expect(mockWriteToLog).toHaveBeenCalledTimes(1);
  });

  // The app keeps running across a sign out, and another server or account
  // has its own home, with its own sections to report.
  test("logs a section again for another server or another account", async () => {
    const section = { items: { parentId: "Shows" } };
    const api = homeServer();
    const otherServer = homeServer();
    otherServer.update({ basePath: "https://other.example.com" });

    await fetchPage(api, section, 4, "user-1");
    await fetchPage(otherServer, section, 4, "user-1");
    await fetchPage(api, section, 4, "user-2");

    expect(mockWriteToLog).toHaveBeenCalledTimes(3);
  });
});

// The server leaves it out unless asked, and a portrait photo is then cut to the
// row's 16:9.
describe("a section that can hold photos", () => {
  test.each([
    { items: { parentId: LIBRARY_ID } },
    { latest: { parentId: LIBRARY_ID } },
  ] satisfies HomeSection[])("asks for their shape: %j", async (section) => {
    const api = homeServer();
    await fetchPage(api, section);

    const { searchParams } = new URL(api.mock.history.get[0].url ?? "");
    expect(searchParams.getAll("fields")).toContain("PrimaryImageAspectRatio");
  });
});

describe("the page size of a section", () => {
  test.each<[string, HomeSection, number]>([
    ["an items section", { items: { limit: 5 } }, 5],
    ["a next up section", { nextUp: { limit: 5 } }, 5],
    ["an upcoming section", { upcoming: { limit: 5 } }, 5],
    ["a limit above the default", { items: { limit: 40 } }, 40],
    ["a section without a limit", { items: {} }, 10],
    ["a section with two queries", { items: {}, upcoming: { limit: 20 } }, 10],
  ])("is what the request asks for: %s", async (_name, section, expected) => {
    const api = homeServer();
    const pageSize = homeSectionPageSize(section);

    await fetchCustomHomeSection(api, {
      section,
      index: 0,
      userId: "user-1",
      pageParam: 0,
      pageSize,
    });

    const { searchParams } = new URL(api.mock.history.get[0].url!);
    expect(searchParams.get("limit")).toBe(String(expected));
    expect(pageSize).toBe(expected);
  });

  test("is the default for a latest section, whose limit is a total", () => {
    expect(homeSectionPageSize({ latest: { limit: 5 } })).toBe(10);
  });
});

describe("an upcoming section", () => {
  test("asks for a page of the episodes about to air in the library it names", async () => {
    const api = homeServer();

    await expect(
      fetchCustomHomeSection(api, {
        section: { upcoming: { parentId: LIBRARY_ID, limit: 25 } },
        index: 0,
        userId: "user-1",
        pageParam: 25,
        pageSize: 10,
      }),
    ).resolves.toEqual(LIBRARY_ITEMS);

    const asked = new URL(api.mock.history.get[0].url!);
    expect(asked.pathname).toBe("/Shows/Upcoming");
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      userId: "user-1",
      parentId: LIBRARY_ID,
      startIndex: "25",
      limit: "25",
    });
  });

  test("asks for every library, a page at a time, when it says nothing", async () => {
    const api = homeServer();

    await expect(fetchPage(api, { upcoming: {} })).resolves.toEqual(
      EVERY_LIBRARY_ITEMS,
    );
    expect(api.mock.history.get[0].url).not.toContain("parentId");
    expect(api.mock.history.get[0].url).toContain("limit=10");
  });

  test("asks for nothing when its library is not an id", async () => {
    const api = homeServer();

    await expect(
      fetchPage(api, { upcoming: { parentId: "Shows" } }),
    ).resolves.toEqual([]);
    expect(api.mock.history.get).toHaveLength(0);
  });
});

describe("the sections of the server's layout", () => {
  const nextUp: HomeSection = { title: "Next", nextUp: {} };

  test("end with a row of upcoming episodes when the setting is on", () => {
    expect(servedHomeSections([nextUp], true)).toEqual([
      nextUp,
      { title: "upcoming.title", orientation: "horizontal", upcoming: {} },
    ]);
  });

  test("are left as they are when the setting is off", () => {
    expect(servedHomeSections([nextUp], false)).toEqual([nextUp]);
  });

  test.each<[string, HomeSection]>([
    ["an upcoming section", { upcoming: { parentId: LIBRARY_ID } }],
    [
      "a custom one on the same route",
      { custom: { endpoint: "/shows/upcoming?limit=5" } },
    ],
  ])("do not get a second row beside %s", (_kind, section) => {
    expect(servedHomeSections([section, nextUp], true)).toEqual([
      section,
      nextUp,
    ]);
  });

  // The first kind a section names is the one drawn.
  test("get the row beside a section that draws something else first", () => {
    const section: HomeSection = { nextUp: {}, upcoming: {} };

    expect(servedHomeSections([section], true)).toHaveLength(2);
  });
});

describe("a custom endpoint section", () => {
  test("asks for nothing when the parentId among its parameters is not an id", async () => {
    const api = homeServer();

    await expect(
      fetchPage(api, customSection("/Items", { ParentId: "Movies" }), 5),
    ).resolves.toEqual([]);
    expect(api.mock.history.get).toHaveLength(0);
  });

  // Jellyfin binds the first parentId sent, whatever the case of its name:
  // 12.2.0 answers parentId=<id>&ParentId=Movies with the library's items, and
  // the same two the other way round with a 400.
  test("loads when the first parentId it sends is an id, whatever follows", async () => {
    const api = homeServer();

    await expect(
      fetchPage(
        api,
        customSection("/Items", { parentId: LIBRARY_ID, ParentId: "Movies" }),
      ),
    ).resolves.toEqual(LIBRARY_ITEMS);
    expect(mockWriteToLog).not.toHaveBeenCalled();
  });

  test("asks for nothing when the first parentId it sends is not an id, whatever follows", async () => {
    const api = homeServer();

    await expect(
      fetchPage(
        api,
        customSection("/Items", { ParentId: "Movies", parentId: LIBRARY_ID }),
      ),
    ).resolves.toEqual([]);
    expect(api.mock.history.get).toHaveLength(0);
  });

  // A blank first one binds as no library, and the server reads no further:
  // 12.2.0 answers parentId=&ParentId=Movies with every library's items.
  test("asks for every library when the first parentId it sends is blank, whatever follows", async () => {
    const api = homeServer();

    await expect(
      fetchPage(
        api,
        customSection("/Items", { parentId: "", ParentId: "Movies" }),
      ),
    ).resolves.toEqual(EVERY_LIBRARY_ITEMS);
  });

  // axios leaves a null out of the request, so the next one is the first sent.
  test("skips a parentId it does not send", async () => {
    const api = homeServer();

    await expect(
      fetchPage(
        api,
        customSection("/Items", { parentId: null, ParentId: "Movies" }),
      ),
    ).resolves.toEqual([]);
    expect(api.mock.history.get).toHaveLength(0);
  });

  test("passes its parameters on as written when they hold an id", async () => {
    const api = homeServer();

    await expect(
      fetchPage(api, customSection("/Items", { parentId: LIBRARY_ID })),
    ).resolves.toEqual(LIBRARY_ITEMS);
    expect(api.mock.history.get[0].params).toMatchObject({
      parentId: LIBRARY_ID,
      userId: "user-1",
    });
  });

  // Android quotes a header value it refuses, and the error reaches the log
  // people attach to public issues.
  test("keeps the values of its headers out of what the app writes once they are sent", async () => {
    const api = homeServer();
    const headers = {
      "X-Picks-Token": " invented-picks-sécret ",
      "X-Numbers": 12345678,
      "X-Unset": null,
    };

    await expect(
      fetchPage(api, { custom: { endpoint: "/Items", headers } }),
    ).resolves.toEqual(EVERY_LIBRARY_ITEMS);

    expect(api.mock.history.get[0].headers).toMatchObject({
      "X-Picks-Token": "invented-picks-sécret",
    });
    expect(
      redactCredentials("refused invented-picks-sécret, then 12345678"),
    ).toBe("refused [redacted], then [redacted]");
  });

  // The plugin sends an endpoint as the admin wrote it, parameters included,
  // and axios appends the query after them.
  describe("with parameters in its address", () => {
    test("asks for nothing when the address names something that is not an id", async () => {
      const api = homeServer();

      await expect(
        fetchPage(api, customSection("/Items?ParentId=Movies")),
      ).resolves.toEqual([]);
      expect(api.mock.history.get).toHaveLength(0);
    });

    test("reads the address before the query", async () => {
      const named = homeServer();
      await expect(
        fetchPage(
          named,
          customSection(`/Items?parentId=${LIBRARY_ID}`, {
            ParentId: "Movies",
          }),
        ),
      ).resolves.toEqual(LIBRARY_ITEMS);

      const unnamed = homeServer();
      await expect(
        fetchPage(
          unnamed,
          customSection("/Items?ParentId=Movies", { parentId: LIBRARY_ID }),
        ),
      ).resolves.toEqual([]);
      expect(unnamed.mock.history.get).toHaveLength(0);
    });

    // axios drops an address's fragment before it appends the query.
    test("ignores what follows a #", async () => {
      const api = homeServer();

      await expect(
        fetchPage(api, customSection("/Items#?ParentId=Movies")),
      ).resolves.toEqual(EVERY_LIBRARY_ITEMS);
    });
  });
});

describe.each([
  ["next up", (parentId?: string): HomeSection => ({ nextUp: { parentId } })],
  ["latest", (parentId?: string): HomeSection => ({ latest: { parentId } })],
])("a %s section", (_kind, section) => {
  test("asks for the library it names", async () => {
    await expect(fetchPage(homeServer(), section(LIBRARY_ID))).resolves.toEqual(
      LIBRARY_ITEMS,
    );
  });

  test("asks for every library when it names none", async () => {
    await expect(fetchPage(homeServer(), section())).resolves.toEqual(
      EVERY_LIBRARY_ITEMS,
    );
  });

  test("asks for nothing when its library is not an id", async () => {
    const api = homeServer();

    await expect(fetchPage(api, section("Movies"))).resolves.toEqual([]);
    expect(api.mock.history.get).toHaveLength(0);
  });
});

// Grouped, a TV library's latest are gathered by series name, which a series
// or a movie has none of: Jellyfin 12 then answers with nothing.
test.each<[string, HomeSection["latest"], string | null]>([
  ["series", { includeItemTypes: ["Series"] }, "false"],
  ["series and movies", { includeItemTypes: ["Series", "Movie"] }, "false"],
  ["episodes", { includeItemTypes: ["Episode"] }, null],
  ["movies and episodes", { includeItemTypes: ["Movie", "Episode"] }, null],
  ["every type", {}, null],
  [
    "what the admin chose",
    { includeItemTypes: ["Series"], groupItems: true },
    "true",
  ],
])(
  "a latest section groups only what can be: %s",
  async (_name, latest, expected) => {
    const api = homeServer();
    await fetchPage(api, { latest });

    const { searchParams } = new URL(api.mock.history.get[0].url!);
    expect(searchParams.get("groupItems")).toBe(expected);
  },
);

// A section is one kind, picked in this order: a custom endpoint left beside
// a next up payload is never asked, so its parameters stop nothing.
test("a next up section ignores the parameters of a custom endpoint it does not use", async () => {
  const api = homeServer();

  await expect(
    fetchPage(api, {
      nextUp: {},
      custom: { endpoint: "/Items", query: { parentId: "Movies" } },
    }),
  ).resolves.toEqual(EVERY_LIBRARY_ITEMS);
  expect(api.mock.history.get[0].url).toContain("/Shows/NextUp");
});

// Square covers load into a lower row than posters, so poster placeholders
// moved the sections under them up once the covers came in.
describe("homeSectionSkeletonRatio", () => {
  test("is square for a section of albums, by either kind of request", () => {
    expect(
      homeSectionSkeletonRatio({ items: { includeItemTypes: ["MusicAlbum"] } }),
    ).toBe(1);
    expect(
      homeSectionSkeletonRatio({
        latest: { includeItemTypes: ["MusicAlbum", "AudioBook"] },
      }),
    ).toBe(1);
  });

  test.each<[string, HomeSection]>([
    ["posters", { items: { includeItemTypes: ["Movie"] } }],
    [
      "a mix with posters",
      { items: { includeItemTypes: ["MusicAlbum", "Movie"] } },
    ],
    ["no kinds", { items: { includeItemTypes: [] } }],
    ["next up", { nextUp: {} }],
    [
      "next up, which is asked for before latest",
      { nextUp: {}, latest: { includeItemTypes: ["MusicAlbum"] } },
    ],
    [
      "a landscape row",
      {
        orientation: "horizontal",
        items: { includeItemTypes: ["MusicAlbum"] },
      },
    ],
  ])("leaves the row's own shape for %s", (_name, section) => {
    expect(homeSectionSkeletonRatio(section)).toBeUndefined();
  });
});
