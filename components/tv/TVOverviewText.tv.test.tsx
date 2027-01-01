import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Provider } from "jotai";
import { DeviceEventEmitter, StyleSheet } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { store } from "@/utils/store";

// OverviewText and the remote's key handler pick their TV side as they load.
stubReactNative({ OS: "android", isTV: true });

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
  useIsFocused: () => true,
  useNavigation: () => ({ isFocused: () => true }),
}));
jest.mock(
  "expo-router/react-navigation",
  () => jest.requireActual("@/test-utils/expoRouter").reactNavigationModule,
);
jest.mock("@/constants/TVTypography", () => ({
  TV_LINE_HEIGHT: 1.3,
  useScaledTVTypography: () => ({ title: 24, body: 18, callout: 16 }),
}));
const mockResetInactivityTimer = jest.fn();
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: mockResetInactivityTimer }),
}));

// The renderer has no native View to receive the focus guide commands.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

const { OverviewText } =
  require("@/components/OverviewText") as typeof import("@/components/OverviewText");
const TVOverviewModal = (
  require("@/app/(auth)/tv-overview-modal") as typeof import("@/app/(auth)/tv-overview-modal")
).default;

const measure = async (text: string, lines: number) => {
  const measurement = screen
    .getAllByText(text, { includeHiddenElements: true })
    .find(({ props }) => props.onTextLayout)!;
  await fireEvent(measurement, "textLayout", {
    nativeEvent: { lines: Array.from({ length: lines }, () => ({})) },
  });
};
const showMore = () =>
  screen.queryByRole("button", { name: /item_card.show_more/ });

afterEach(() => {
  jest.useRealTimers();
  store.set(tvOverviewModalAtom, null);
});

test("Show more gets the focus back when the overview changed behind the dialog", async () => {
  jest.useFakeTimers();
  const { rerender } = await render(<OverviewText text='The old overview' />);
  await measure("The old overview", 5);
  const opener = showMore()!;
  await fireEvent.press(opener);

  await rerender(<OverviewText text='The new overview' />);
  // Focusable all along: Android drops a focus request made in between.
  expect(showMore()).toBe(opener);
  await measure("The new overview", 5);
  await act(async () => {
    for (const listener of mockFocusListeners) listener();
    jest.runAllTimers();
  });

  expect(showMore()).toBe(opener);
  expect(opener.props.hasTVPreferredFocus).toBe(true);
});

test("Show more stays for the focus when the overview got short behind the dialog", async () => {
  jest.useFakeTimers();
  const { rerender } = await render(<OverviewText text='A long overview' />);
  await measure("A long overview", 5);
  const opener = showMore()!;
  await fireEvent.press(opener);

  await rerender(<OverviewText text='Short' />);
  await measure("Short", 1);
  await act(async () => {
    store.set(tvOverviewModalAtom, null);
    for (const listener of mockFocusListeners) listener();
    jest.runAllTimers();
  });

  expect(showMore()).toBe(opener);
  expect(opener.props.focusable).toBe(true);
  expect(opener.props.hasTVPreferredFocus).toBe(true);

  // Once the focus moves on, it is an ordinary short preview again.
  await fireEvent(opener, "blur");
  expect(showMore()).toBeNull();
  expect(opener.props.focusable).toBe(false);
});

test("a new overview is measured again", async () => {
  const { rerender } = await render(<OverviewText text='A long overview' />);
  await measure("A long overview", 5);
  expect(showMore()).toBeOnTheScreen();

  await rerender(<OverviewText text='Short' />);
  await measure("Short", 1);
  expect(showMore()).toBeNull();
});

test("moving the focus to the preview counts as activity", async () => {
  await render(<OverviewText text='A long overview' />);
  await measure("A long overview", 5);

  await fireEvent(showMore()!, "focus");

  expect(mockResetInactivityTimer).toHaveBeenCalledTimes(1);
});

test("the remote's keys count as activity while the dialog is open", async () => {
  store.set(tvOverviewModalAtom, "A long overview");
  const dialog = await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );
  const pressDown = () =>
    act(async () => {
      DeviceEventEmitter.emit("onHWKeyEvent", { eventType: "down" });
    });

  await pressDown();
  expect(mockResetInactivityTimer).toHaveBeenCalledTimes(1);

  await dialog.unmount();
  await pressDown();
  expect(mockResetInactivityTimer).toHaveBeenCalledTimes(1);
});

// On tvOS the native text view scrolls on a swipe and sends no key to JS.
test("scrolling the overview counts as activity", async () => {
  store.set(tvOverviewModalAtom, "A long overview");
  await render(
    <Provider store={store}>
      <TVOverviewModal />
    </Provider>,
  );
  const [scroller] = screen.root!.queryAll(
    (node) => node.props.isTVSelectable === true,
  );

  await fireEvent.scroll(scroller, {
    nativeEvent: { contentOffset: { y: 200 } },
  });

  expect(mockResetInactivityTimer).toHaveBeenCalledTimes(1);
});

// The padded preview took the focus with nothing in it.
test("a description that is only markup shows no overview", async () => {
  await render(
    <Provider store={store}>
      <OverviewText text='<p><br /></p>' />
    </Provider>,
  );

  expect(screen.toJSON()).toBeNull();
});

// In Large and Extra Large the line was as tall as the font size alone: less
// than the font needs, so the accents of the first line were cut off.
test("a line of the overview has the height the font needs", async () => {
  await render(<OverviewText text='Élodie revient' />);

  for (const line of screen.getAllByText("Élodie revient", {
    includeHiddenElements: true,
  })) {
    const { fontSize, lineHeight } = StyleSheet.flatten(line.props.style);
    expect(lineHeight / fontSize).toBeGreaterThanOrEqual(1.2);
  }
});
