import type {
  BaseItemDto,
  BaseItemKind,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import type { CardData } from "@/components/cards/CardData";
import { MORE_WITH_ACTOR_LIMIT } from "@/constants/CastCrew";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { MoreMoviesWithActor } from "./MoreMoviesWithActor";

interface ItemsRequest {
  includeItemTypes: BaseItemKind[];
}

const mockLibrary: Partial<Record<BaseItemKind, BaseItemDto[]>> = {};
const mockGetItems = jest.fn();

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getLibraryApi: () => ({ getItems: mockGetItems }),
}));
// Navigation and the action sheet stay out of it: a card is its title.
jest.mock("@/components/cards/useItemCardBehavior", () => ({
  useItemCardBehavior: ({ items }: { items: BaseItemDto[] }) => ({
    cards: items.map(({ Id, Name }) => ({ id: Id, title: Name })),
    handlePress: () => {},
    actionSheet: null,
  }),
}));
const MockCard = ({ card }: { card: CardData }) => (
  <Text testID='card'>{card.title}</Text>
);
jest.mock("@/components/cards/Card", () => ({
  Card: (props: { card: CardData }) => MockCard(props),
}));
jest.mock(
  "@shopify/flash-list",
  () => jest.requireActual("@/test-utils/flashList").flashListModule,
);

const title = (
  Type: BaseItemKind,
  Name: string,
  premiered?: string,
): BaseItemDto => ({
  Id: Name,
  Name,
  Type,
  PremiereDate: premiered && `${premiered}T00:00:00.0000000Z`,
});

const answer = async ({ includeItemTypes }: ItemsRequest) => ({
  data: { Items: includeItemTypes.flatMap((type) => mockLibrary[type] ?? []) },
});

const renderRow = (currentItem: BaseItemDto = { Id: "current" }) =>
  render(
    <MoreMoviesWithActor
      actorId='actor'
      actorName='Mckenna Grace'
      currentItem={currentItem}
    />,
    { wrapper: QueryWrapper },
  );

const cardTitles = () =>
  screen.queryAllByTestId("card").map((card) => card.props.children);

beforeEach(() => {
  mockLibrary.Movie = [];
  mockLibrary.Series = [];
  mockGetItems.mockReset().mockImplementation(answer);
});

// Jellyfin takes seconds over a request that names two types.
test("asks for the movies and the series in a request each", async () => {
  await renderRow({ Id: "episode", SeriesId: "show" });

  await waitFor(() => expect(mockGetItems).toHaveBeenCalledTimes(2));
  const requests: ItemsRequest[] = mockGetItems.mock.calls.map(([r]) => r);
  expect(requests.map((request) => request.includeItemTypes)).toEqual([
    ["Movie"],
    ["Series"],
  ]);
  for (const request of requests) {
    expect(request).toMatchObject({
      personIds: ["actor"],
      excludeItemIds: ["show", "episode"],
      sortBy: ["PremiereDate", "ProductionYear", "SortName"],
      sortOrder: ["Descending", "Descending", "Ascending"],
      limit: MORE_WITH_ACTOR_LIMIT,
    });
  }
});

test("shows both types as one list, newest first and undated last", async () => {
  mockLibrary.Movie = [
    title("Movie", "New movie", "2025-06-01"),
    title("Movie", "Old movie", "1968-04-02"),
    title("Movie", "Undated movie"),
  ];
  mockLibrary.Series = [
    title("Series", "Newest series", "2026-01-01"),
    title("Series", "Middle series", "2017-04-26"),
  ];

  await renderRow();

  await waitFor(() =>
    expect(cardTitles()).toEqual([
      "Newest series",
      "New movie",
      "Middle series",
      "Old movie",
      "Undated movie",
    ]),
  );
});

// The server puts it at the start of its year, and the merge has to as well.
test("sorts a title that only has a year among that year's titles", async () => {
  mockLibrary.Movie = [
    title("Movie", "Dated 2024", "2024-05-01"),
    { ...title("Movie", "Only 2024"), ProductionYear: 2024 },
    title("Movie", "Dated 2010", "2010-07-16"),
  ];
  mockLibrary.Series = [title("Series", "Dated 2023", "2023-12-31")];

  await renderRow();

  await waitFor(() =>
    expect(cardTitles()).toEqual([
      "Dated 2024",
      "Only 2024",
      "Dated 2023",
      "Dated 2010",
    ]),
  );
});

test("holds no more titles than one request used to bring", async () => {
  const many = (type: BaseItemKind) =>
    Array.from({ length: MORE_WITH_ACTOR_LIMIT }, (_, i) =>
      title(type, `${type} ${i}`, "2020-01-01"),
    );
  mockLibrary.Movie = many("Movie");
  mockLibrary.Series = many("Series");

  await renderRow();

  await waitFor(() => expect(cardTitles()).toHaveLength(MORE_WITH_ACTOR_LIMIT));
});

test("draws nothing until it has a title to show", async () => {
  const waiting: (() => void)[] = [];
  mockGetItems.mockImplementation(async (request: ItemsRequest) => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    return answer(request);
  });
  mockLibrary.Movie = [title("Movie", "Gifted", "2017-04-07")];

  await renderRow();
  await waitFor(() => expect(waiting).toHaveLength(2));
  expect(screen.queryByText("item_card.more_with")).toBeNull();

  await act(async () => {
    for (const resolve of waiting) resolve();
  });
  await waitFor(() => expect(cardTitles()).toEqual(["Gifted"]));
  expect(screen.getByText("item_card.more_with")).toBeTruthy();
});

test("draws nothing for an actor with nothing else in the library", async () => {
  await renderRow();

  await waitFor(() => expect(mockGetItems).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(screen.toJSON()).toBeNull();
});
