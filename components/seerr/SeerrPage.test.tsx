import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { CanceledError } from "axios";
import type React from "react";
import { toast } from "sonner-native";
import "@/augmentations";
import Page from "@/app/(auth)/(tabs)/(home,libraries,search,more,pinned,tv-favorites,tv-watchlists)/seerr/page";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { appRouter } from "@/test-utils/stubModules";
import { Permission } from "@/utils/seerr/permissions";
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
  type TvDetails,
} from "@/utils/seerr/types";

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
  approveRequest: jest.fn(),
  declineRequest: jest.fn(),
  submitIssue: jest.fn(),
  imageProxy: (path: string) => `proxy:${path}`,
};
let mockPermissions = 32;
const mockRefreshAfterRequest = jest.fn();
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({
    seerrApi: mockSeerrApi,
    seerrUser: { id: 7, permissions: mockPermissions },
    requestMedia: jest.fn(),
    refreshAfterRequest: mockRefreshAfterRequest,
    getTitle: jest.requireActual("@/utils/seerr/media").titleOf,
    getYear: jest.requireActual("@/utils/seerr/media").yearOf,
    getMediaType: jest.requireActual("@/utils/seerr/media").mediaTypeOf,
  }),
  seerrPublicSettingsQuery: () => ({
    queryKey: ["seerr", "settings", "public"],
    queryFn: async () => ({}),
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
const mockPresentReport = jest.fn();
const mockReportProps = jest.fn();
jest.mock("@/components/seerr/ReportIssueModal", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: React.forwardRef((props: unknown, ref: React.Ref<unknown>) => {
      mockReportProps(props);
      React.useImperativeHandle(ref, () => ({ present: mockPresentReport }));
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
  const tree = () => (
    <QueryWrapper>
      <Page />
    </QueryWrapper>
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

    await fireEvent.press(await screen.findByText("common.play"));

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

// A sign-out cuts the answer on its way, and whoever asked has left.
describe("a pending request answered from the page", () => {
  beforeEach(() => {
    mockPermissions = 32 | Permission.MANAGE_REQUESTS;
    mockRefreshAfterRequest.mockReset();
    jest.mocked(toast.error).mockClear();
    jest.spyOn(console, "error").mockImplementation(() => {});
    mockSeerrApi.tvDetails.mockResolvedValue({
      ...DETAILS,
      mediaInfo: {
        ...DETAILS.mediaInfo,
        requests: [{ id: 5, status: MediaRequestStatus.PENDING }],
      },
    });
  });

  afterEach(() => {
    mockPermissions = 32;
    jest.restoreAllMocks();
  });

  test.each([
    ["an approval", "seerr.approve", "approveRequest"],
    ["a decline", "seerr.decline", "declineRequest"],
  ] as const)(
    "says nothing of %s that was cut",
    async (_what, button, route) => {
      mockSeerrApi[route].mockRejectedValue(new CanceledError());
      await renderPage();

      await fireEvent.press(await screen.findByText(button));

      expect(mockSeerrApi[route]).toHaveBeenCalledWith(5);
      expect(toast.error).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
      expect(mockRefreshAfterRequest).not.toHaveBeenCalled();
    },
  );

  test.each([
    [
      "an approval",
      "seerr.approve",
      "approveRequest",
      "seerr.toasts.failed_to_approve_request",
    ],
    [
      "a decline",
      "seerr.decline",
      "declineRequest",
      "seerr.toasts.failed_to_decline_request",
    ],
  ] as const)(
    "reports %s that failed",
    async (_what, button, route, message) => {
      mockSeerrApi[route].mockRejectedValue(new Error("refused"));
      await renderPage();

      await fireEvent.press(await screen.findByText(button));

      expect(toast.error).toHaveBeenCalledWith(message);
    },
  );
});

// The library's pages report through the same form: this one had its own,
// which could not name a season and said nothing when Seerr refused.
describe("reporting an issue from Seerr's page", () => {
  const HELD = {
    ...DETAILS,
    seasons: [
      { seasonNumber: 1, episodeCount: 13 },
      { seasonNumber: 2, episodeCount: 18 },
    ],
    mediaInfo: {
      ...DETAILS.mediaInfo,
      status: MediaStatus.PARTIALLY_AVAILABLE,
      seasons: [{ seasonNumber: 2, status: MediaStatus.AVAILABLE }],
    },
  } as unknown as TvDetails;
  const reportButton = () =>
    screen.queryByRole("button", { name: "seerr.report_issue_button" });

  beforeEach(() => {
    mockPresentReport.mockReset();
    mockReportProps.mockReset();
    mockSeerrApi.tvDetails.mockResolvedValue(HELD);
  });
  afterEach(() => {
    mockPermissions = 32;
  });

  test("opens the shared form with the seasons the library holds", async () => {
    mockPermissions = Permission.REQUEST | Permission.CREATE_ISSUES;
    await renderPage();
    await screen.findByText("common.play");

    await fireEvent.press(reportButton()!);

    expect(mockPresentReport).toHaveBeenCalledTimes(1);
    expect(mockReportProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mediaId: 44,
        mediaType: MediaType.TV,
        title: "South Park",
        seasons: [{ seasonNumber: 2, episodeCount: 18 }],
      }),
    );
  });

  test("has no report button without the right to report", async () => {
    mockPermissions = Permission.REQUEST;
    await renderPage();
    await screen.findByText("common.play");

    expect(reportButton()).toBeNull();
  });
});

describe("details Seerr did not give", () => {
  // What the page really offers without details: nothing to play or request.
  const withoutDetails = () => {
    mockOffer = { ...mockOffer, requestMore: false, offersRequest: false };
  };
  const refetchOnFocus = () =>
    act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

  afterEach(() => {
    onlineManager.setOnline(true);
    focusManager.setFocused(undefined);
  });

  test("says so, and shows the title once a retry gets them", async () => {
    withoutDetails();
    mockSeerrApi.tvDetails.mockRejectedValue(new Error("Network Error"));
    await renderPage();
    expect(await screen.findByText("seerr.details_unavailable")).toBeTruthy();

    mockSeerrApi.tvDetails.mockResolvedValue(DETAILS);
    await fireEvent.press(screen.getByText("home.retry"));

    expect(await screen.findByText("common.play")).toBeTruthy();
    expect(screen.queryByText("seerr.details_unavailable")).toBeNull();
  });

  // The query waits for the connection and has not failed.
  test("says so while the query waits for the network", async () => {
    withoutDetails();
    onlineManager.setOnline(false);
    await renderPage();

    expect(await screen.findByText("seerr.details_unavailable")).toBeTruthy();
  });

  test("says nothing while they load", async () => {
    withoutDetails();
    mockSeerrApi.tvDetails.mockReturnValue(new Promise(() => {}));
    await renderPage();

    expect(screen.queryByText("seerr.details_unavailable")).toBeNull();
  });

  test("keeps the details it has when a later refetch fails", async () => {
    await renderPage();
    await screen.findByText("common.play");
    mockSeerrApi.tvDetails.mockClear();
    mockSeerrApi.tvDetails.mockRejectedValue(new Error("Network Error"));

    await refetchOnFocus();

    expect(mockSeerrApi.tvDetails).toHaveBeenCalled();
    expect(await screen.findByText("common.play")).toBeTruthy();
    expect(screen.queryByText("seerr.details_unavailable")).toBeNull();
  });
});
