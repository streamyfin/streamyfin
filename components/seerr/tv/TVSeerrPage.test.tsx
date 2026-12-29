import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { CanceledError } from "axios";
import { createStore, Provider as JotaiProvider } from "jotai";
import type React from "react";
import { toast } from "sonner-native";
import { pendingIdleCallbacks } from "@/test-utils/idleCallback";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import { tvIssueModalAtom } from "@/utils/atoms/tvIssueModal";
import { tvSeasonSelectModalAtom } from "@/utils/atoms/tvSeasonSelectModal";
import { Permission } from "@/utils/seerr/permissions";
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
  type TvDetails,
} from "@/utils/seerr/types";
import { store } from "@/utils/store";
import { TVSeerrPage } from "./TVSeerrPage";

// react-test-renderer has no native view behind TVFocusGuideView: its
// component calls setDestinations on a native ref that never exists. A plain
// View stands in, the way stubReactNative patches Platform in place.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

let mockFocused = true;
let mockSegments = ["(auth)", "(tabs)", "(tv-favorites)"];
const DEFAULT_PARAMS = {
  id: "2190",
  mediaType: MediaType.TV,
  mediaTitle: "South Park",
  releaseYear: "1997",
  posterSrc: "",
};
let mockParams: Record<string, string> = { ...DEFAULT_PARAMS };

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useSegments: () => mockSegments,
  useIsFocused: () => mockFocused,
  useFocusEffect: () => {},
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);

const mockSeerrApi = {
  tvDetails: jest.fn(),
  approveRequest: jest.fn(),
  declineRequest: jest.fn(),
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
  }),
  seerrPublicSettingsQuery: () => ({
    queryKey: ["seerr", "settings", "public"],
    queryFn: async () => ({}),
  }),
}));
let mockOffer = {
  hasAdvancedRequestPermission: false,
  requestMore: true,
  offersRequest: true,
  isSettingsLoading: false,
};
jest.mock("@/hooks/useSeerrRequestOffer", () => ({
  useSeerrRequestOffer: () => mockOffer,
}));
jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);

/** Mounts of the action row's buttons: a remount of the row re-mounts them. */
let mockButtonMounts = 0;
jest.mock("@/components/tv", () => ({
  TVButton: ({
    children,
    onPress,
    disabled,
    hasTVPreferredFocus,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    hasTVPreferredFocus?: boolean;
  }) => {
    jest.requireActual("react").useEffect(() => {
      mockButtonMounts++;
    }, []);
    const { Pressable: MockPressable } = jest.requireActual("react-native");
    return (
      <MockPressable
        role='button'
        aria-label={hasTVPreferredFocus ? "preferred" : undefined}
        onPress={onPress}
        disabled={disabled}
      >
        {children}
      </MockPressable>
    );
  },
}));
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: () => {},
    handleBlur: () => {},
    animatedStyle: {},
  }),
}));
jest.mock("@/components/seerr/tv/TVSeerrSeasons", () => ({
  TVSeerrSeasons: () => null,
}));
jest.mock("@/components/GenreTags", () => ({ GenreTags: () => null }));
jest.mock("@/components/Ratings", () => ({
  Ratings: () => null,
  SeerrRatings: () => null,
}));

const DETAILS = {
  id: 2190,
  name: "South Park",
  firstAirDate: "1997-08-13",
  overview: "Overview",
  mediaInfo: { id: 44, jellyfinMediaId: "jf-1", requests: [] },
  externalIds: {},
  seasons: [],
  genres: [],
  credits: { cast: [{ id: 123, name: "Ada Actor", character: "Hero" }] },
} as unknown as TvDetails;

const MODAL = {
  series: DETAILS,
  title: "South Park",
  mediaId: 2190,
  hasAdvancedRequestPermission: false,
  onRequested: () => {},
};

const renderPage = async (store: ReturnType<typeof createStore>) => {
  const tree = () => (
    <QueryWrapper>
      <JotaiProvider store={store}>
        <TVSeerrPage />
      </JotaiProvider>
    </QueryWrapper>
  );
  return { tree, view: await render(tree()) };
};

/** Settles the details query: react-query schedules its own timers, so the
 * flush runs them. Nothing idle is pending yet at load time. */
const flush = async () => {
  await act(async () => {
    jest.runAllTimers();
  });
  await act(async () => {});
};

const openAndCloseSeasonModal = async (
  store: ReturnType<typeof createStore>,
) => {
  await act(async () => {
    store.set(tvSeasonSelectModalAtom, MODAL);
  });
  await act(async () => {
    store.set(tvSeasonSelectModalAtom, null);
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockFocused = true;
  mockSegments = ["(auth)", "(tabs)", "(tv-favorites)"];
  mockParams = { ...DEFAULT_PARAMS };
  mockButtonMounts = 0;
  mockOffer = {
    hasAdvancedRequestPermission: false,
    requestMore: true,
    offersRequest: true,
    isSettingsLoading: false,
  };
  mockSeerrApi.tvDetails.mockResolvedValue(DETAILS);
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  // The season picker lives on the global store: no modal state outlives a
  // test, passed or failed.
  store.set(tvSeasonSelectModalAtom, null);
});

describe("TVSeerrPage action row focus restoration", () => {
  test.each([
    [
      "season select",
      (store: ReturnType<typeof createStore>) => {
        store.set(tvSeasonSelectModalAtom, MODAL);
      },
      (store: ReturnType<typeof createStore>) => {
        store.set(tvSeasonSelectModalAtom, null);
      },
    ],
    [
      "issue",
      (store: ReturnType<typeof createStore>) => {
        store.set(tvIssueModalAtom, { title: "South Park", mediaId: 44 });
      },
      (store: ReturnType<typeof createStore>) => {
        store.set(tvIssueModalAtom, null);
      },
    ],
  ])(
    "android TV: closing the %s modal remounts the row once the idle callback fires",
    async (_name, openModal, closeModal) => {
      stubReactNative({ OS: "android", isTV: true });
      const store = createStore();
      await renderPage(store);
      await flush();
      expect(screen.getByText("common.play")).toBeTruthy();
      const mountsAfterLoad = mockButtonMounts;

      await act(async () => {
        openModal(store);
      });
      await act(async () => {
        closeModal(store);
      });

      // The remount waits for the idle task, so the modal's focus trap is
      // gone before the row asks for focus again.
      expect(pendingIdleCallbacks()).toBe(1);
      expect(mockButtonMounts).toBe(mountsAfterLoad);

      await act(async () => {
        jest.runAllTimers();
      });

      expect(pendingIdleCallbacks()).toBe(0);
      expect(mockButtonMounts).toBeGreaterThan(mountsAfterLoad);
    },
  );

  test("tvOS: a closed modal schedules no idle callback and never remounts the row", async () => {
    stubReactNative({ OS: "ios", isTV: true });
    const store = createStore();
    await renderPage(store);
    await flush();
    expect(screen.getByText("common.play")).toBeTruthy();
    const mountsAfterLoad = mockButtonMounts;

    await openAndCloseSeasonModal(store);
    expect(pendingIdleCallbacks()).toBe(0);

    await act(async () => {
      jest.runAllTimers();
    });
    expect(mockButtonMounts).toBe(mountsAfterLoad);
  });

  test("android TV: losing focus before the idle callback cancels it and retries on return; unmounting leaves nothing pending", async () => {
    stubReactNative({ OS: "android", isTV: true });
    const store = createStore();
    const { tree, view } = await renderPage(store);
    await flush();
    const mountsAfterLoad = mockButtonMounts;

    await openAndCloseSeasonModal(store);
    expect(pendingIdleCallbacks()).toBe(1);

    // A pushed screen takes the focus before the idle task runs: the task is
    // cancelled, and the row is not remounted under the wrong screen.
    mockFocused = false;
    await view.rerender(tree());
    expect(pendingIdleCallbacks()).toBe(0);
    expect(mockButtonMounts).toBe(mountsAfterLoad);

    // Back on the page, the remount is scheduled again.
    mockFocused = true;
    await view.rerender(tree());
    expect(pendingIdleCallbacks()).toBe(1);

    await act(async () => {
      jest.runAllTimers();
    });
    expect(mockButtonMounts).toBeGreaterThan(mountsAfterLoad);

    // Once more, then unmounted before it fires: nothing leaks.
    await openAndCloseSeasonModal(store);
    expect(pendingIdleCallbacks()).toBe(1);
    await act(async () => {
      await view.unmount();
    });
    expect(pendingIdleCallbacks()).toBe(0);
  });
});

describe("TVSeerrPage routing", () => {
  test("plays within the tab group the page was opened from", async () => {
    stubReactNative({ OS: "android", isTV: true });
    const store = createStore();
    await renderPage(store);
    await flush();

    await fireEvent.press(screen.getByText("common.play"));

    expect(appRouter.push).toHaveBeenCalledWith({
      pathname: "/(auth)/(tabs)/(tv-favorites)/series/[id]",
      params: { id: "jf-1" },
    });
  });

  test("opens a person within the tab group the page was opened from", async () => {
    stubReactNative({ OS: "android", isTV: true });
    const store = createStore();
    await renderPage(store);
    await flush();

    await fireEvent.press(await screen.findByText("Ada Actor"));

    expect(appRouter.push).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(tv-favorites)/seerr/person/123",
    );
  });
});

describe("TVSeerrPage auto request", () => {
  // The provisional offer reads the specials off until /settings/public
  // answers; settling on it would latch a false and the picker never opens.
  // The season picker is the global modal atom — the same store the app's
  // provider holds.
  test("holds the season picker while the public settings answer is still out", async () => {
    stubReactNative({ OS: "android", isTV: true });
    mockParams = { ...DEFAULT_PARAMS, autoRequest: "true" };
    mockOffer = {
      ...mockOffer,
      offersRequest: false,
      isSettingsLoading: true,
    };
    const { tree, view } = await renderPage(store);
    await flush();
    expect(store.get(tvSeasonSelectModalAtom)).toBeNull();

    mockOffer = {
      ...mockOffer,
      offersRequest: true,
      isSettingsLoading: false,
    };
    await view.rerender(tree());
    expect(store.get(tvSeasonSelectModalAtom)).not.toBeNull();
  });
});

// An account switch cuts the answer on its way, and whoever asked has left.
describe("TVSeerrPage pending request", () => {
  beforeEach(() => {
    stubReactNative({ OS: "ios", isTV: true });
    mockPermissions = 32 | Permission.MANAGE_REQUESTS;
    mockRefreshAfterRequest.mockReset();
    jest.mocked(toast.error).mockClear();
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
  });

  const press = async (button: string) => {
    await renderPage(createStore());
    await flush();
    await fireEvent.press(screen.getByText(button));
    await flush();
  };

  test.each([
    ["an approval", "seerr.approve", "approveRequest"],
    ["a decline", "seerr.decline", "declineRequest"],
  ] as const)(
    "says nothing of %s that was cut",
    async (_what, button, route) => {
      mockSeerrApi[route].mockRejectedValue(new CanceledError());

      await press(button);

      expect(mockSeerrApi[route]).toHaveBeenCalledWith(5);
      expect(toast.error).not.toHaveBeenCalled();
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

      await press(button);

      expect(toast.error).toHaveBeenCalledWith(message);
    },
  );
});

describe("reporting an issue from the TV's Seerr page", () => {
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

  beforeEach(() => {
    mockSeerrApi.tvDetails.mockResolvedValue(HELD);
  });
  afterEach(() => {
    mockPermissions = 32;
    store.set(tvIssueModalAtom, null);
  });

  test("offers the seasons the library holds", async () => {
    mockPermissions = Permission.REQUEST | Permission.CREATE_ISSUES;
    await renderPage(createStore());
    await flush();

    await fireEvent.press(screen.getByText("seerr.report_issue_button"));

    expect(store.get(tvIssueModalAtom)).toMatchObject({
      title: "South Park",
      mediaId: 44,
      seasons: [{ seasonNumber: 2, episodeCount: 18 }],
    });
  });

  // Android TV focuses nothing on its own once the sheet closes, and the row
  // mounts again then: one of its buttons has to ask for the focus.
  test.each([
    ["alone in the row, takes the focus", undefined, true],
    ["beside Play, leaves it the focus", "jf-1", false],
  ])("the report button, %s", async (_name, jellyfinMediaId, takesFocus) => {
    mockPermissions = Permission.CREATE_ISSUES;
    mockOffer = { ...mockOffer, offersRequest: false };
    mockSeerrApi.tvDetails.mockResolvedValue({
      ...HELD,
      mediaInfo: { ...HELD.mediaInfo, jellyfinMediaId },
    });
    await renderPage(createStore());
    await flush();

    const preferred = screen.getByRole("button", { name: "preferred" });
    expect(
      within(preferred).queryByText("seerr.report_issue_button") !== null,
    ).toBe(takesFocus);
  });

  test("has no report button without the right to report", async () => {
    mockPermissions = Permission.REQUEST;
    await renderPage(createStore());
    await flush();

    expect(screen.getByText("common.play")).toBeTruthy();
    expect(screen.queryByText("seerr.report_issue_button")).toBeNull();
  });
});

describe("TVSeerrPage without details", () => {
  const withoutDetails = () => {
    mockOffer = { ...mockOffer, requestMore: false, offersRequest: false };
  };

  afterEach(() => {
    onlineManager.setOnline(true);
    focusManager.setFocused(undefined);
  });

  test("says so, and shows the title once a retry gets them", async () => {
    withoutDetails();
    mockSeerrApi.tvDetails.mockRejectedValue(new Error("Network Error"));
    await renderPage(store);
    await flush();
    expect(screen.getByText("seerr.details_unavailable")).toBeTruthy();

    mockSeerrApi.tvDetails.mockResolvedValue(DETAILS);
    await fireEvent.press(screen.getByText("home.retry"));
    await flush();

    expect(screen.getByText("common.play")).toBeTruthy();
    expect(screen.queryByText("seerr.details_unavailable")).toBeNull();
  });

  // The query waits for the connection and has not failed.
  test("says so while the query waits for the network", async () => {
    withoutDetails();
    onlineManager.setOnline(false);
    await renderPage(store);
    await flush();

    expect(screen.getByText("seerr.details_unavailable")).toBeTruthy();
  });

  test("says nothing while they load", async () => {
    withoutDetails();
    mockSeerrApi.tvDetails.mockReturnValue(new Promise(() => {}));
    await renderPage(store);
    await flush();

    expect(screen.queryByText("seerr.details_unavailable")).toBeNull();
  });

  test("keeps the details it has when a later refetch fails", async () => {
    await renderPage(store);
    await flush();
    mockSeerrApi.tvDetails.mockClear();
    mockSeerrApi.tvDetails.mockRejectedValue(new Error("Network Error"));

    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await flush();

    expect(mockSeerrApi.tvDetails).toHaveBeenCalled();
    expect(screen.getByText("common.play")).toBeTruthy();
    expect(screen.queryByText("seerr.details_unavailable")).toBeNull();
  });
});
