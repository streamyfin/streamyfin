import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  BaseItemKind,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getPersonTitles } from "./getPersonTitles";

interface ItemsRequest {
  includeItemTypes: BaseItemKind[];
  startIndex?: number;
  limit: number;
}

const mockGetItems = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getLibraryApi: () => ({ getItems: mockGetItems }),
}));

const PAGE_SIZE = 4;

/** Titles of one type, a year apart, the newest first as the server has them. */
const titles = (Type: BaseItemKind, newest: number, count: number) =>
  Array.from({ length: count }, (_, i): BaseItemDto => {
    const year = newest - i;
    return {
      Id: `${Type} ${year}`,
      Type,
      PremiereDate: `${year}-01-01T00:00:00.0000000Z`,
    };
  });

const serve = (library: Partial<Record<BaseItemKind, BaseItemDto[]>>) =>
  mockGetItems.mockImplementation(
    async ({ includeItemTypes, startIndex = 0, limit }: ItemsRequest) => ({
      data: {
        Items: includeItemTypes
          .flatMap((type) => library[type] ?? [])
          .slice(startIndex, startIndex + limit),
      },
    }),
  );

const page = (startIndex: number) =>
  getPersonTitles({
    api: {} as Api,
    userId: "user",
    personId: "person",
    startIndex,
    limit: PAGE_SIZE,
  });

/** Every page, asked for the way the row does: until one comes back short. */
const allPages = async () => {
  const loaded: BaseItemDto[] = [];
  for (;;) {
    const next = await page(loaded.length);
    loaded.push(...next);
    if (next.length < PAGE_SIZE) return loaded.map(({ Id }) => Id);
  }
};

beforeEach(() => mockGetItems.mockReset());

// Jellyfin takes seconds over a request that names two types.
test("never names two types in one request", async () => {
  serve({});
  await page(0);

  const types = mockGetItems.mock.calls.map(([r]) => r.includeItemTypes);
  expect(types).toEqual([["Movie"], ["Series"]]);
});

test("pages through both types without a gap or a repeat", async () => {
  // All the series are older than the first movies, so the first page is movies
  // only, and the types then take turns.
  serve({ Movie: titles("Movie", 2026, 9), Series: titles("Series", 2021, 5) });

  expect(await allPages()).toEqual([
    "Movie 2026",
    "Movie 2025",
    "Movie 2024",
    "Movie 2023",
    "Movie 2022",
    "Movie 2021",
    "Series 2021",
    "Movie 2020",
    "Series 2020",
    "Movie 2019",
    "Series 2019",
    "Movie 2018",
    "Series 2018",
    "Series 2017",
  ]);
});

// The server has a title with only a year at the start of that year, and orders
// it by name against one that premiered on that day.
test("keeps the server's order of a tie that a page ends in", async () => {
  const newer = titles("Movie", 2026, PAGE_SIZE - 1);
  serve({
    Movie: [
      ...newer,
      { Id: "A, only 2020", Type: "Movie", ProductionYear: 2020 },
      { ...titles("Movie", 2020, 1)[0], Id: "B, 1 January 2020" },
    ],
  });

  expect(await allPages()).toEqual([
    ...newer.map(({ Id }) => Id),
    "A, only 2020",
    "B, 1 January 2020",
  ]);
});

test("ends on an empty page when the titles fill the last one", async () => {
  serve({ Movie: titles("Movie", 2026, PAGE_SIZE) });

  expect(await page(PAGE_SIZE)).toEqual([]);
  expect(await allPages()).toHaveLength(PAGE_SIZE);
});

test("fails when one type does, so the row never caches half a list", async () => {
  mockGetItems.mockImplementation(async (request: ItemsRequest) => {
    if (request.includeItemTypes.includes("Series")) throw new Error("down");
    return { data: { Items: titles("Movie", 2026, 1) } };
  });

  await expect(page(0)).rejects.toThrow("down");
});
