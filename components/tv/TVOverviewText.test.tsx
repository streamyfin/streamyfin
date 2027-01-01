import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Provider } from "jotai";
import { Activity } from "react";
import { Platform } from "react-native";
import TVOverviewModal from "@/app/(auth)/tv-overview-modal";
import { OverviewText } from "@/components/OverviewText";
import { router as appRouter } from "@/test-utils/expoRouter";
import { pressTVBack } from "@/test-utils/tvBackPress";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { store } from "@/utils/store";
import { TVOverviewText } from "./TVOverviewText";

let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useFocusEffect: (effect: React.EffectCallback) => {
    const { useEffect } = jest.requireActual("react");
    useEffect(() => {
      mockFocusListeners.add(effect);
      return () => mockFocusListeners.delete(effect);
    }, [effect]);
  },
  useIsFocused: () => mockFocused,
  useNavigation: () => ({ isFocused: () => mockFocused }),
}));
jest.mock("expo-router/react-navigation", () => ({
  NavigationContext: jest.requireActual("react").createContext({
    isFocused: () => mockFocused,
    getParent: () => ({}),
    addListener: (event: string, listener: () => void) => {
      if (event === "focus") mockFocusListeners.add(listener);
      return () => mockFocusListeners.delete(listener);
    },
  }),
}));
jest.mock("@/constants/TVTypography", () => ({
  TV_LINE_HEIGHT: 1.3,
  useScaledTVTypography: () => ({ title: 24, body: 18, callout: 16 }),
}));
jest.mock(
  "@/providers/InactivityProvider",
  () => jest.requireActual("@/test-utils/stubModules").inactivityModule,
);

// The renderer has no native View to receive the focus guide commands.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

const overview = "An overview with a beginning, a middle, and an ending.";

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  mockFocused = true;
  store.set(tvOverviewModalAtom, null);
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

test("phone overviews still expand inline", async () => {
  await render(<OverviewText text={overview} characterLimit={11} />);

  await fireEvent.press(screen.getByText("item_card.show_more"));

  expect(screen.getByText(overview)).toBeOnTheScreen();
  expect(appRouter.push).not.toHaveBeenCalled();
});

test("TV opens the full overview only when its preview is truncated", async () => {
  const preview = await render(<TVOverviewText text={overview} />);
  const measurement = screen
    .getAllByText(overview, { includeHiddenElements: true })
    .find(({ props }) => props.onTextLayout)!;

  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: 4 }, () => ({})) },
  });
  expect(screen.queryByRole("button")).toBeNull();

  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: 5 }, () => ({})) },
  });
  await fireEvent.press(
    screen.getByRole("button", { name: /item_card.show_more/ }),
  );

  expect(appRouter.push).toHaveBeenCalledWith("/(auth)/tv-overview-modal");
  await preview.unmount();

  const dialog = await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );
  expect(screen.getByText(overview).props.numberOfLines).toBeUndefined();

  // Back closes the dialog: it has no Close button.
  expect(screen.queryByRole("button", { name: "common.close" })).toBeNull();
  await act(async () => {
    expect(pressTVBack()).toBe(true);
    expect(pressTVBack()).toBe(true);
  });
  expect(appRouter.back).toHaveBeenCalledTimes(1);
  await dialog.unmount();
  expect(store.get(tvOverviewModalAtom)).toBeNull();
});

test("the dialog keeps its overview and handles Back after its effects replay", async () => {
  store.set(tvOverviewModalAtom, overview);
  const dialog = (mode: "visible" | "hidden") => (
    <Provider store={store}>
      <Activity mode={mode}>
        <TVOverviewModal />
      </Activity>
    </Provider>
  );
  const { rerender, unmount } = await render(dialog("visible"));
  await rerender(dialog("hidden"));
  await rerender(dialog("visible"));

  expect(screen.getByText(overview)).toBeOnTheScreen();
  expect(store.get(tvOverviewModalAtom)).toBe(overview);
  await act(async () => {
    expect(pressTVBack()).toBe(true);
  });
  expect(appRouter.back).toHaveBeenCalledTimes(1);
  await unmount();
  expect(store.get(tvOverviewModalAtom)).toBeNull();
});

test("the dialog's text scrolls in a focusable TV scroll view", async () => {
  store.set(tvOverviewModalAtom, overview);

  await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );

  const [scroller] = screen.root!.queryAll(
    (node) => node.props.isTVSelectable === true,
  );
  expect(scroller).toBeDefined();
  expect(screen.getByText(overview)).toBeOnTheScreen();
});

async function renderTruncatedOverview() {
  await render(<TVOverviewText text={overview} />);
  const measurement = screen
    .getAllByText(overview, { includeHiddenElements: true })
    .find(({ props }) => props.onTextLayout)!;

  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: 5 }, () => ({})) },
  });

  return screen.getByRole("button", { name: /item_card.show_more/ });
}

test("the truncated description stays focusable so a focus restore is never dropped", async () => {
  const opener = await renderTruncatedOverview();
  expect(opener.props.focusable).toBe(true);
  expect(opener.props.disabled).toBeFalsy();
});

test("Android TV keeps the same Show more button ready for Select after every Back", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.useFakeTimers();
  const opener = await renderTruncatedOverview();

  for (let count = 1; count <= 3; count++) {
    await fireEvent.press(opener);
    expect(appRouter.push).toHaveBeenCalledTimes(count);
    expect(opener.props.hasTVPreferredFocus).toBe(false);
    await act(async () => {
      store.set(tvOverviewModalAtom, null);
      for (const listener of mockFocusListeners) listener();
      jest.runAllTimers();
    });

    // A replacement can draw the focus ring yet receive no D-pad events.
    expect(opener).toBeOnTheScreen();
    expect(opener.props.focusable).toBe(true);
    expect(opener.props.hasTVPreferredFocus).toBe(true);
  }
});

test("a late press after blur leaves Show more available on return", async () => {
  const opener = await renderTruncatedOverview();
  mockFocused = false;
  await fireEvent.press(opener);
  expect(appRouter.push).not.toHaveBeenCalled();
  expect(store.get(tvOverviewModalAtom)).toBeNull();

  mockFocused = true;
  await fireEvent.press(opener);
  expect(appRouter.push).toHaveBeenCalledWith("/(auth)/tv-overview-modal");
});

test("Show more can retry after a failed push", async () => {
  const opener = await renderTruncatedOverview();
  appRouter.push.mockImplementationOnce(() => {
    throw new Error("Push failed");
  });

  await expect(fireEvent.press(opener)).rejects.toThrow("Push failed");
  expect(store.get(tvOverviewModalAtom)).toBeNull();

  await fireEvent.press(opener);
  expect(appRouter.push).toHaveBeenCalledTimes(2);
  expect(store.get(tvOverviewModalAtom)).toBe(overview);
});
