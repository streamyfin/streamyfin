// Spec for Seerr's search on the TV, app/(auth)/(tabs)/(search)/index.tsx down
// to its results. It lives here rather than next to the page because Expo
// Router turns every file under app/ into a route.
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import SearchPage from "@/app/(auth)/(tabs)/(search)/index";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { makeSeerrApi, makeUseSeerr } from "@/test-utils/seerr";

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
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
jest.mock("@/components/seerr/discover/TVDiscover", () => ({
  TVDiscover: () => null,
}));
jest.mock("@/components/tv/TVSeerrPosterCard", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVSeerrPosterCard: ({ item }: { item: { title?: string } }) => (
      <Text>{item.title}</Text>
    ),
  };
});
// The phone's search, which a TV never mounts.
jest.mock("@/components/seerr/SeerrIndexPage", () => ({
  SeerrIndexPage: () => null,
  SeerrSearchSort: jest.requireActual("@/components/search/searchSort")
    .SeerrSearchSort,
}));

// The real client on a transport the spec answers for.
let mockAnswer: () =>
  | { status?: number; data?: unknown }
  | Promise<{ status?: number; data?: unknown }>;
const mockApi = makeSeerrApi(() => undefined);
mockApi.search = async () => {
  const { status = 200, data } = await mockAnswer();
  if (status !== 200) throw new Error(`Seerr answered ${status}`);
  return data as Awaited<ReturnType<typeof mockApi.search>>;
};
const mockUseSeerr = makeUseSeerr(mockApi);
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

const searchDiscover = async (text: string) => {
  stubReactNative({ OS: "android", isTV: true });
  await render(<SearchPage />, { wrapper: createPerfWrapper().Wrapper });
  await fireEvent.press(screen.getByText("search.discover"));
  await fireEvent.changeText(screen.getByTestId("tv-search-field"), text);
};

afterEach(() => jest.restoreAllMocks());

// A Seerr that did not answer read as one that knows no such title.
test("says the search failed when Seerr does not answer", async () => {
  mockAnswer = () => ({ status: 503 });
  await searchDiscover("dune");

  expect(await screen.findByText(FAILED)).toBeTruthy();
  expect(screen.queryByText(NOTHING_FOUND)).toBeNull();
});

// The remote is on the button: taking it away for the skeleton would send the
// focus to the tab bar.
test("keeps Retry on screen until the new answer", async () => {
  mockAnswer = () => ({ status: 503 });
  await searchDiscover("dune");
  await screen.findByText(FAILED);

  let answer = (_page: ReturnType<typeof found>) => {};
  mockAnswer = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  await fireEvent.press(screen.getByText("home.retry"));
  expect(screen.getByText("home.retry")).toBeTruthy();

  await act(async () => answer(found(dune)));
  expect(await screen.findByText("Dune")).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});

// Both the page and its results said it, one under the other.
test("says once that nothing was found when Seerr answers with no result", async () => {
  mockAnswer = () => found();
  await searchDiscover("qzxv");

  await screen.findAllByText(NOTHING_FOUND);
  expect(screen.getAllByText(NOTHING_FOUND)).toHaveLength(1);
  expect(screen.queryByText(FAILED)).toBeNull();
});
