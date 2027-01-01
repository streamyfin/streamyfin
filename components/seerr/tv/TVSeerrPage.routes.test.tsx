// Spec for the title's page under the two sheets that request it, on real
// routes: what the page does while an accepted request closes the sheet.
import { Stack } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { Provider } from "jotai";
import TVRequestModalPage from "@/app/(auth)/tv-request-modal";
import TVSeasonSelectModalPage from "@/app/(auth)/tv-season-select-modal";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { cardAround, cardOf, openRoutes } from "@/test-utils/tvModalRoutes";
import { ANIME_KEYWORD_ID } from "@/utils/seerr/data";
import { MediaType } from "@/utils/seerr/types";
import { store } from "@/utils/store";
import { TVSeerrPage } from "./TVSeerrPage";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
  useTVTextGrowth: () => 1,
}));
jest.mock("@/components/tv", () => ({
  TVButton: jest.requireActual("@/components/tv/TVButton").TVButton,
  TVOptionSelector: jest.requireActual("@/components/tv/TVOptionSelector")
    .TVOptionSelector,
}));
// Its cards load their episodes: only a season's own request button is here.
jest.mock("@/components/seerr/tv/TVSeerrSeasons", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    TVSeerrSeasons: ({
      onRequestSeason,
    }: {
      onRequestSeason: (seasonNumber: number) => void;
    }) => <Text onPress={() => onRequestSeason(2)}>Request season 2</Text>,
  };
});
jest.mock("@/components/GenreTags", () => ({ GenreTags: () => null }));
jest.mock("@/components/Ratings", () => ({ SeerrRatings: () => null }));

let mockAdvanced = true;
jest.mock("@/hooks/useSeerrRequestOffer", () => ({
  useSeerrRequestOffer: (details?: { mediaInfo?: unknown }) => ({
    hasAdvancedRequestPermission: mockAdvanced,
    requestMore: false,
    // As Seerr's own rule: not again once the title is requested.
    offersRequest: !details?.mediaInfo,
    isSettingsLoading: false,
  }),
}));

// Whole series only, so the season sheet has nothing to choose first.
jest.mock("@/hooks/useSeerrPublicSettings", () => ({
  useSeerrPublicSettings: () => ({ partialRequestsEnabled: false }),
}));

const mockDetails = jest.fn();
// Accepted at once: the page is told, then the sheet closes.
const mockRequestMedia = jest.fn(
  async (_title: string, _body: unknown, onSuccess: () => void) => onSuccess(),
);
const mockSeerr = {
  seerrUser: { id: 1, displayName: "Viewer", permissions: 32 },
  seerrApi: {
    movieDetails: mockDetails,
    tvDetails: mockDetails,
    imageProxy: (path: string) => path,
    userQuota: async () => ({ movie: {}, tv: {} }),
    service: async () => [{ id: 0, name: "Service", isDefault: true }],
    serviceDetails: async () => ({
      server: { activeProfileId: 1, activeDirectory: "/films", activeTags: [] },
      profiles: [{ id: 1, name: "HD" }],
      rootFolders: [{ id: 1, path: "/films" }],
      tags: [],
    }),
  },
  requestMedia: mockRequestMedia,
  refreshAfterRequest: jest.fn(),
  getTitle: () => "Title",
  getYear: () => "2020",
};
jest.mock("@/hooks/useSeerr", () => ({ useSeerr: () => mockSeerr }));

const REQUEST = "(auth)/tv-request-modal";
const SEASONS = "(auth)/tv-season-select-modal";
const OVERVIEW = "What it is about";

const details = {
  id: 7,
  overview: OVERVIEW,
  externalIds: {},
  genres: [],
  credits: { cast: [] },
  seasons: [
    { id: 1, seasonNumber: 1, episodeCount: 8, name: "Season 1" },
    { id: 2, seasonNumber: 2, episodeCount: 8, name: "Season 2" },
  ],
};

const openPage = async (mediaType: MediaType) => {
  const modal = { presentation: "transparentModal" } as const;
  const app = await renderRouter(
    {
      _layout: () => (
        <Provider store={store}>
          <QueryWrapper>
            <Stack>
              <Stack.Screen name={REQUEST} options={modal} />
              <Stack.Screen name={SEASONS} options={modal} />
            </Stack>
          </QueryWrapper>
        </Provider>
      ),
      index: () => <TVSeerrPage />,
      [REQUEST]: TVRequestModalPage,
      [SEASONS]: TVSeasonSelectModalPage,
    },
    { initialUrl: `/?id=7&mediaType=${mediaType}` },
  );
  await screen.findByText(OVERVIEW);
  return app;
};

beforeEach(() => {
  stubReactNative({ OS: "ios", isTV: true });
  mockDetails.mockReset().mockResolvedValue(details);
  mockRequestMedia.mockClear();
});
afterEach(() => jest.restoreAllMocks());

// The button the sheet was opened from left the page while the sheet closed,
// for a spinner or because the title is now requested. tvOS then gave the focus
// to the tab bar, not to the page.
test.each([
  ["request", MediaType.MOVIE, true, "seerr.quality_profile", REQUEST],
  ["season", MediaType.TV, false, "seerr.request_series", SEASONS],
])(
  "an accepted %s sheet closes over a page that changes only once it has the focus back",
  async (_sheet, mediaType, advanced, opened, route) => {
    mockAdvanced = advanced;
    const app = await openPage(mediaType);
    await fireEvent.press(screen.getByText("seerr.request_button"));
    await screen.findByText(opened);
    expect(openRoutes(app)).toEqual(["index", route]);

    let answer = (_details: unknown) => {};
    mockDetails.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    // The season sheet's button stays off until the quota is known.
    const send = () => screen.getAllByText("seerr.request_button").at(-1)!;
    await waitFor(() => expect(cardOf(send())).toBeEnabled());
    await fireEvent.press(send());
    expect(mockRequestMedia).toHaveBeenCalledTimes(1);
    expect(openRoutes(app)).toEqual(["index"]);
    expect(mockDetails).toHaveBeenCalledTimes(2);
    expect(cardAround("seerr.request_button").props.focusable).toBe(true);

    // What it would act on is out of date until the answer.
    await fireEvent.press(screen.getByText("seerr.request_button"));
    expect(openRoutes(app)).toEqual(["index"]);

    // The answer lands while tvOS is still closing the sheet.
    await act(async () => {
      answer({ ...details, overview: "Reloaded", mediaInfo: { id: 9 } });
      // React Query tells its readers on a timer.
      await jest.advanceTimersByTimeAsync(20);
    });
    expect(screen.queryByText("Reloaded")).toBeNull();
    expect(cardAround("seerr.request_button").props.focusable).toBe(true);

    // From inside the page: a focus event bubbles up to it.
    await fireEvent(screen.getByText("2020"), "focus");
    expect(await screen.findByText("Reloaded")).toBeTruthy();
    expect(screen.queryByText("seerr.request_button")).toBeNull();
  },
);

// Its row takes the focus as it mounts, so there the spinner still has a use.
test("on Android TV the page is remounted by a reload", async () => {
  stubReactNative({ OS: "android", isTV: true });
  mockAdvanced = true;
  await openPage(MediaType.MOVIE);
  await fireEvent.press(screen.getByText("seerr.request_button"));
  await screen.findByText("seerr.quality_profile");

  let answer = (_details: unknown) => {};
  mockDetails.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const send = () => screen.getAllByText("seerr.request_button").at(-1)!;
  await waitFor(() => expect(cardOf(send())).toBeEnabled());
  await fireEvent.press(send());
  await waitFor(() => expect(screen.queryByText(OVERVIEW)).toBeNull());

  await act(async () => answer({ ...details, overview: "Reloaded" }));
  expect(await screen.findByText("Reloaded")).toBeTruthy();
});

// Sonarr can keep its anime apart. The TV asked for one with the profile, the
// folder and the tags of any other series, where the phone and Seerr do not.
describe("the advanced sheet of a series", () => {
  const ANIME = { profileId: 2, rootFolder: "/anime", tags: [2] };
  const SERIES = { profileId: 1, rootFolder: "/series", tags: [1] };
  const animeKeyword = { id: ANIME_KEYWORD_ID, name: "anime" };

  beforeEach(() => {
    mockAdvanced = true;
    jest.spyOn(mockSeerr.seerrApi, "serviceDetails").mockResolvedValue({
      server: {
        activeProfileId: 1,
        activeDirectory: "/series",
        activeTags: [1],
        activeAnimeProfileId: 2,
        activeAnimeDirectory: "/anime",
        activeAnimeTags: [2],
      },
      profiles: [
        { id: 1, name: "HD" },
        { id: 2, name: "Remux anime" },
      ],
      rootFolders: [
        { id: 1, path: "/series" },
        { id: 2, path: "/anime" },
      ],
      tags: [
        { id: 1, label: "series" },
        { id: 2, label: "anime" },
      ],
    } as never);
  });

  const press = async (label: string) => {
    const button = () => screen.getAllByText(label).at(-1)!;
    // Off until what it needs is known: the quota, then the service.
    await waitFor(() => expect(cardOf(button())).toBeEnabled());
    await fireEvent.press(button());
  };

  test.each([
    ["an anime", [animeKeyword], ANIME],
    ["any other series", [{ id: 1, name: "satire" }], SERIES],
  ])(
    "asks for %s with Sonarr's own settings for it, from the season sheet",
    async (_kind, keywords, expected) => {
      mockDetails.mockResolvedValue({ ...details, keywords });
      const app = await openPage(MediaType.TV);

      await press("seerr.request_button");
      await screen.findByText("seerr.request_series");
      await press("seerr.request_button");
      await screen.findByText("seerr.quality_profile");
      expect(openRoutes(app)).toEqual(["index", REQUEST]);

      await press("seerr.request_button");
      expect(mockRequestMedia.mock.calls.at(-1)?.[1]).toMatchObject({
        seasons: [1, 2],
        ...expected,
      });
    },
  );

  test("asks for one season of an anime with them too", async () => {
    mockDetails.mockResolvedValue({ ...details, keywords: [animeKeyword] });
    await openPage(MediaType.TV);

    await fireEvent.press(screen.getByText("Request season 2"));
    expect(await screen.findByText("Remux anime")).toBeTruthy();
    expect(screen.getByText("/anime")).toBeTruthy();

    await press("seerr.request_button");
    expect(mockRequestMedia.mock.calls.at(-1)?.[1]).toMatchObject({
      seasons: [2],
      ...ANIME,
    });
  });
});
