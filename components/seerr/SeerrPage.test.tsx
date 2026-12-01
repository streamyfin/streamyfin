import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type React from "react";
import "@/augmentations";
import Page from "@/app/(auth)/(tabs)/(home,libraries,search,more,tv-favorites,tv-watchlists)/seerr/page";
import { appRouter } from "@/test-utils/stubModules";
import { MediaType, type TvDetails } from "@/utils/seerr/types";

// The route of a "Request more" arrival: lightweight params, with no
// overview nor votes of their own, and the tab group the series page sat in.
let mockSegments = ["(auth)", "(tabs)", "(more)"];
const mockParams = {
  id: "2190",
  mediaType: MediaType.TV,
  mediaTitle: "South Park",
  releaseYear: "1997",
  posterSrc: "",
  autoRequest: "true",
};

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useSegments: () => mockSegments,
  useIsFocused: () => true,
  useNavigation: () => ({ setOptions: () => {} }),
  useFocusEffect: (callback: () => undefined | (() => void)) => {
    jest.requireActual("react").useEffect(() => callback?.(), [callback]);
  },
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);

const mockSeerrApi = {
  tvDetails: jest.fn(),
  tvRatings: jest.fn(),
  imageProxy: (path: string) => `proxy:${path}`,
};
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({
    seerrApi: mockSeerrApi,
    seerrUser: { id: 7, permissions: 32 },
    requestMedia: jest.fn(),
    refreshAfterRequest: jest.fn(),
    getTitle: jest.requireActual("@/utils/seerr/media").titleOf,
    getYear: jest.requireActual("@/utils/seerr/media").yearOf,
    getMediaType: jest.requireActual("@/utils/seerr/media").mediaTypeOf,
  }),
}));
// The offer rule is covered in its own specs; here the page simply offers.
let mockOffer = {
  hasAdvancedRequestPermission: false,
  requestMore: true,
  offersRequest: true,
  isSettingsLoading: false,
};
jest.mock("@/hooks/useSeerrRequestOffer", () => ({
  useSeerrRequestOffer: () => mockOffer,
}));

// Everything around what is under test: the page chrome, the season table,
// the modals. The overview and the ratings stay real — they are the test.
jest.mock("@/components/ParallaxPage", () => ({
  ParallaxScrollView: ({ children }: { children: React.ReactNode }) => children,
}));
const mockPresentRequestModal = jest.fn();
jest.mock("@/components/seerr/RequestModal", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: React.forwardRef((_props: unknown, ref: React.Ref<unknown>) => {
      React.useImperativeHandle(ref, () => ({
        present: mockPresentRequestModal,
      }));
      return null;
    }),
  };
});
jest.mock("@/components/series/SeerrSeasons", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/seerr/DetailFacts", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/seerr/Cast", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/series/SeriesActions", () => ({
  ItemActions: () => null,
}));
jest.mock("@/components/seerr/AwaitTitleButton", () => ({
  AwaitTitleButton: () => null,
}));
jest.mock("@/components/GenreTags", () => ({ GenreTags: () => null }));
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: () => null,
}));
// The TV page reaches native modules through the TV focus chain; this spec
// renders the phone page only.
jest.mock("@/components/seerr/tv", () => ({ TVSeerrPage: () => null }));

const DETAILS = {
  id: 2190,
  name: "South Park",
  firstAirDate: "1997-08-13",
  overview: "Follows four boys in a small Colorado town.",
  voteAverage: 8.5,
  voteCount: 1200,
  mediaInfo: { id: 44, jellyfinMediaId: "jf-1", requests: [] },
  externalIds: {},
  keywords: [],
  seasons: [],
} as unknown as TvDetails;

const renderPage = async () => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
  return { tree, view: await render(tree()) };
};

beforeEach(() => {
  mockSegments = ["(auth)", "(tabs)", "(more)"];
  mockOffer = {
    hasAdvancedRequestPermission: false,
    requestMore: true,
    offersRequest: true,
    isSettingsLoading: false,
  };
  mockPresentRequestModal.mockReset();
  mockSeerrApi.tvDetails.mockResolvedValue(DETAILS);
  mockSeerrApi.tvRatings.mockResolvedValue({});
});

describe("Seerr page on a lightweight Request-more arrival", () => {
  test("renders the fetched overview and TMDB rating the params never carried", async () => {
    await renderPage();

    // Neither the overview nor the votes came with the route: both are the
    // details answer's, or the page would say nothing at all.
    expect(
      await screen.findByText("Follows four boys in a small Colorado town."),
    ).toBeTruthy();
    expect(await screen.findByText("85%")).toBeTruthy();
  });

  test("plays within the tab group the page was opened from", async () => {
    await renderPage();

    fireEvent.press(await screen.findByText("common.play"));

    expect(appRouter.push).toHaveBeenCalledWith({
      pathname: "/(auth)/(tabs)/(more)/series/[id]",
      params: { id: "jf-1" },
    });
  });

  // The provisional offer reads the specials off until /settings/public
  // answers; settling on it would latch a false and never open the picker.
  test("holds the auto request while the public settings answer is still out", async () => {
    mockOffer = {
      ...mockOffer,
      offersRequest: false,
      isSettingsLoading: true,
    };
    const { tree, view } = await renderPage();
    await screen.findByText("Follows four boys in a small Colorado town.");
    expect(mockPresentRequestModal).not.toHaveBeenCalled();

    mockOffer = {
      ...mockOffer,
      offersRequest: true,
      isSettingsLoading: false,
    };
    await view.rerender(tree());
    expect(mockPresentRequestModal).toHaveBeenCalledTimes(1);
  });
});
