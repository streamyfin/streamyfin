// Spec for Seerr's search on the TV, app/(auth)/(tabs)/(search)/index.tsx down
// to its results. It lives here rather than next to the page because Expo
// Router turns every file under app/ into a route.
import { onlineManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";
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
    TVSeerrPosterCard: ({
      item,
      hasTVPreferredFocus,
    }: {
      item: { title?: string };
      hasTVPreferredFocus?: boolean;
    }) => <Text hasTVPreferredFocus={hasTVPreferredFocus}>{item.title}</Text>,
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

const duneTwo = { id: 2, mediaType: "movie", title: "Dune: Part Two" };

const NOTHING_FOUND = "search.no_results_found_for";
const FAILED = "seerr.search_unavailable";

const searchDiscover = async (text: string) => {
  stubReactNative({ OS: "android", isTV: true });
  await render(<SearchPage />, { wrapper: createPerfWrapper().Wrapper });
  await fireEvent.press(screen.getByText("search.discover"));
  await fireEvent.changeText(screen.getByTestId("tv-search-field"), text);
};

// The remote presses what it is on.
const pressRetry = async () => {
  await fireEvent(screen.getByText("home.retry"), "focus");
  await fireEvent.press(screen.getByText("home.retry"));
};
const leaveRetry = () => fireEvent(screen.getByText("home.retry"), "blur");
const wantsFocus = (title: string) =>
  !!screen.getByText(title).props.hasTVPreferredFocus;

afterEach(() => {
  onlineManager.setOnline(true);
  jest.restoreAllMocks();
});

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
  await pressRetry();
  expect(screen.getByText("home.retry")).toBeTruthy();

  await act(async () => answer(found(dune)));
  expect(await screen.findByText("Dune")).toBeTruthy();
  expect(screen.queryByText(FAILED)).toBeNull();
});

// Apple TV only moves down onto what is right below: from the filters, on the
// left, the centered button is reached through a guide as wide as the page.
test("leads down to Retry from anywhere above it", async () => {
  mockAnswer = () => ({ status: 503 });
  await searchDiscover("dune");
  await screen.findByText(FAILED);

  let guide = screen.getByText("home.retry").parent;
  while (guide && !guide.props.autoFocus) guide = guide.parent;
  expect(guide).toBeTruthy();
  const around = StyleSheet.flatten(guide?.parent?.props.style) ?? {};
  expect(around.alignItems ?? "stretch").toBe("stretch");
});

// A search that failed once is remembered as such, but nobody pressed Retry.
test("does not say a search failed while it is asked again", async () => {
  mockAnswer = () => ({ status: 503 });
  await searchDiscover("dune");
  await screen.findByText(FAILED);

  mockAnswer = () => found(duneTwo);
  await fireEvent.changeText(screen.getByTestId("tv-search-field"), "dune 2");
  await screen.findByText("Dune: Part Two");

  mockAnswer = () => new Promise(() => {});
  await fireEvent.changeText(screen.getByTestId("tv-search-field"), "dune");
  await waitFor(() => expect(screen.queryByText("Dune: Part Two")).toBeNull());
  expect(screen.queryByText(FAILED)).toBeNull();
});

// The button that held the focus goes with the message.
test("hands the focus to the first result of a retry, never while typing", async () => {
  mockAnswer = () => ({ status: 503 });
  await searchDiscover("dune");
  await screen.findByText(FAILED);

  mockAnswer = () => found(dune, duneTwo);
  await pressRetry();
  await screen.findByText("Dune");
  expect(wantsFocus("Dune")).toBe(true);
  expect(wantsFocus("Dune: Part Two")).toBe(false);

  await fireEvent.changeText(screen.getByTestId("tv-search-field"), "dune 2");
  await waitFor(() => expect(wantsFocus("Dune")).toBe(false));
});

// The page searches 200 ms after the last letter: until then, the answer is
// still that of the text Retry was pressed for.
test("leaves the focus to the search field when a retry answers while typing", async () => {
  mockAnswer = () => ({ status: 503 });
  await searchDiscover("dune");
  await screen.findByText(FAILED);

  let answer = (_page: ReturnType<typeof found>) => {};
  mockAnswer = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  await pressRetry();
  await leaveRetry();
  await fireEvent.changeText(screen.getByTestId("tv-search-field"), "dune 2");
  await act(async () => answer(found(dune)));

  expect(await screen.findByText("Dune")).toBeTruthy();
  expect(wantsFocus("Dune")).toBe(false);
});

// Retry failed as well, then the network came back and the search left on its
// own.
test.each([
  { where: "elsewhere", left: true },
  { where: "still on Retry", left: false },
])(
  "after a failed retry, results that come on their own with the focus $where",
  async ({ left }) => {
    mockAnswer = () => ({ status: 503 });
    await searchDiscover("dune");
    await screen.findByText(FAILED);
    await pressRetry();
    await screen.findByText(FAILED);
    if (left) await leaveRetry();

    mockAnswer = () => found(dune);
    await act(async () => onlineManager.setOnline(false));
    await act(async () => onlineManager.setOnline(true));

    expect(await screen.findByText("Dune")).toBeTruthy();
    expect(wantsFocus("Dune")).toBe(!left);
  },
);

// Both the page and its results said it, one under the other.
test("says once that nothing was found when Seerr answers with no result", async () => {
  mockAnswer = () => found();
  await searchDiscover("qzxv");

  await screen.findAllByText(NOTHING_FOUND);
  expect(screen.getAllByText(NOTHING_FOUND)).toHaveLength(1);
  expect(screen.queryByText(FAILED)).toBeNull();
});
