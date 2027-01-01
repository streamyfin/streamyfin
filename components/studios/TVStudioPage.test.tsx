import { fireEvent, render, screen } from "@testing-library/react-native";
import { TV_CONTENT_GAP } from "@/constants/TVSizes";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { stubReactNative } from "@/test-utils/reactNative";
import { scaleSize } from "@/utils/scaleSize";
import { TVStudioPage } from "./TVStudioPage";

const mockLoadMore = jest.fn();
let mockTopInset = 0;

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({
    top: mockTopInset,
    right: 0,
    bottom: 0,
    left: 0,
  }),
}));

// Set when the first page could not be loaded.
let mockRetryLoad: (() => void) | undefined;
let mockIsLoading = false;

jest.mock("@/hooks/useStudioItems", () => ({
  useStudioItems: () => ({
    studio: { Name: "Ghibli" },
    items: mockRetryLoad || mockIsLoading ? [] : [{ Id: "a", Name: "a" }],
    isLoading: mockIsLoading,
    loadMore: mockLoadMore,
    retryLoad: mockRetryLoad,
  }),
}));
// The poster is not what is under test, and it reaches for native modules.
jest.mock("@/components/tv/TVPosterCard", () => ({
  TVPosterCard: () => null,
}));
// The real button reaches for the session and its native modules.
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: jest.requireActual("react-native").Pressable,
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => "/",
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: () => ({ showItemActions: jest.fn() }),
}));
jest.mock("@/constants/TVSizes", () => ({
  ...jest.requireActual("@/constants/TVSizes"),
  useScaledTVSizes: () => ({
    padding: { horizontal: 60 },
    gaps: { item: 24 },
    posters: { poster: 300 },
  }),
}));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ title: 40, body: 24 }),
}));

const SCREEN_HEIGHT = 1080;

const layOut = async (contentHeight: number) => {
  await render(<TVStudioPage studioId='studio-1' />, {
    wrapper: UnderNativeTabs,
  });
  const list = screen.getByTestId("studio-grid");
  await fireEvent(list, "layout", {
    nativeEvent: { layout: { height: SCREEN_HEIGHT } },
  });
  await fireEvent(list, "contentSizeChange", 1920, contentHeight);
};

describe("TVStudioPage", () => {
  beforeEach(() => {
    stubReactNative();
    mockTopInset = 0;
    mockRetryLoad = undefined;
    mockIsLoading = false;
  });

  test.each([60, 157])(
    "uses standard Apple TV spacing with inset %i",
    async (inset) => {
      stubReactNative({ OS: "ios", isTV: true });
      mockTopInset = scaleSize(inset);

      await render(<TVStudioPage studioId='studio-1' />, {
        wrapper: UnderNativeTabs,
      });

      expect(
        screen.getByTestId("studio-grid").props.contentContainerStyle,
      ).toMatchObject({
        paddingTop: scaleSize(TVOS_TAB_BAR_TOP_INSET + TV_CONTENT_GAP),
      });
    },
  );

  test("keeps the existing Android TV spacing", async () => {
    stubReactNative({ OS: "android", isTV: true });
    mockTopInset = 17;

    await render(<TVStudioPage studioId='studio-1' />, {
      wrapper: UnderNativeTabs,
    });

    expect(
      screen.getByTestId("studio-grid").props.contentContainerStyle,
    ).toMatchObject({ paddingTop: 117 });
  });

  test("says the titles could not be loaded and offers a retry", async () => {
    mockRetryLoad = jest.fn();
    await render(<TVStudioPage studioId='studio-1' />, {
      wrapper: UnderNativeTabs,
    });

    expect(screen.getByText("common.something_went_wrong")).toBeTruthy();
    expect(screen.queryByText("search.no_results")).toBeNull();
    // Nothing else on the page can take the focus.
    expect(
      screen.getByText("home.retry").parent?.parent?.props.hasTVPreferredFocus,
    ).toBe(true);
    await fireEvent.press(screen.getByText("home.retry"));
    expect(mockRetryLoad).toHaveBeenCalledTimes(1);
  });

  // The focus would leave the page with it, and on Android TV land on a tab.
  test("keeps Retry in place while the titles are asked for again", async () => {
    mockIsLoading = true;
    const view = await render(<TVStudioPage studioId='studio-1' />, {
      wrapper: UnderNativeTabs,
    });
    expect(screen.queryByText("home.retry")).toBeNull();

    mockIsLoading = false;
    mockRetryLoad = jest.fn();
    await view.rerender(<TVStudioPage studioId='studio-1' />);
    const retry = screen.getByText("home.retry");

    mockIsLoading = true;
    mockRetryLoad = undefined;
    await view.rerender(<TVStudioPage studioId='studio-1' />);
    expect(screen.getByText("home.retry")).toBe(retry);
    expect(retry).toHaveStyle({ opacity: 0 });

    mockIsLoading = false;
    await view.rerender(<TVStudioPage studioId='studio-1' />);
    expect(screen.queryByText("home.retry")).toBeNull();
  });

  // The next page is asked for on scroll, and a grid no taller than the
  // screen never scrolls: at the smallest poster size a page fits on it.
  test("asks for the next page when the first does not fill the screen", async () => {
    await layOut(SCREEN_HEIGHT - 200);

    expect(mockLoadMore).toHaveBeenCalled();
  });

  test("leaves a grid taller than the screen to its scrolling", async () => {
    await layOut(SCREEN_HEIGHT * 2);

    expect(mockLoadMore).not.toHaveBeenCalled();
  });
});
