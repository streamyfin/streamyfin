import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type React from "react";
import { pendingIdleCallbacks } from "@/test-utils/idleCallback";
import { stubReactNative } from "@/test-utils/reactNative";
import { appRouter } from "@/test-utils/stubModules";
import { tvIssueModalAtom } from "@/utils/atoms/tvIssueModal";
import { tvSeasonSelectModalAtom } from "@/utils/atoms/tvSeasonSelectModal";
import { MediaType, type TvDetails } from "@/utils/seerr/types";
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
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
  }) => {
    jest.requireActual("react").useEffect(() => {
      mockButtonMounts++;
    }, []);
    const { Pressable: MockPressable } = jest.requireActual("react-native");
    return (
      <MockPressable onPress={onPress} disabled={disabled}>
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
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <TVSeerrPage />
      </JotaiProvider>
    </QueryClientProvider>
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
      view.unmount();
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

    fireEvent.press(screen.getByText("common.play"));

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

    fireEvent.press(await screen.findByText("Ada Actor"));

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
