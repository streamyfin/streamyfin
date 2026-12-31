import { fireEvent, render, screen } from "@testing-library/react-native";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { makeSeerrApi, makeUseSeerr } from "@/test-utils/seerr";
import { SeerrIndexPage } from "./SeerrIndexPage";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
}));
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
// Discover's rows and the posters load and draw by themselves.
jest.mock("@/components/seerr/discover/Discover", () => () => null);
jest.mock("@/components/posters/SeerrPoster", () => {
  const { Text } = jest.requireActual("react-native");
  return ({ item }: { item: { title?: string } }) => <Text>{item.title}</Text>;
});

// The real client on a transport the spec answers for.
let mockAnswer: { status?: number; data?: unknown };
const mockUseSeerr = makeUseSeerr(makeSeerrApi(() => mockAnswer));
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));

const found = (...results: object[]) => ({
  data: { page: 1, totalPages: 1, totalResults: results.length, results },
});
const dune = { id: 1, mediaType: "movie", title: "Dune" };

const NOTHING_FOUND = "search.no_results_found_for";
const FAILED = "seerr.search_unavailable";

const search = (searchQuery: string) =>
  render(<SeerrIndexPage searchQuery={searchQuery} />, {
    wrapper: QueryWrapper,
  });

// A Seerr that did not answer read as one that knows no such title.
test("says the search failed when Seerr does not answer, and tries again", async () => {
  mockAnswer = { status: 503 };
  await search("dune");

  expect(await screen.findByText(FAILED)).toBeTruthy();
  expect(screen.queryByText(NOTHING_FOUND)).toBeNull();

  mockAnswer = found(dune);
  await fireEvent.press(screen.getByText("home.retry"));

  expect(await screen.findByText("Dune")).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});

test("still says nothing was found when Seerr answers with no result", async () => {
  mockAnswer = found();
  await search("qzxv");

  expect(await screen.findByText(NOTHING_FOUND)).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});
