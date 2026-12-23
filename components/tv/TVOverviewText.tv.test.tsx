import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { tvOverviewModalAtom } from "@/utils/atoms/tvOverviewModal";
import { store } from "@/utils/store";

// OverviewText picks its TV side as it loads.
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
  useScaledTVTypography: () => ({ title: 24, body: 18, callout: 16 }),
}));

const { OverviewText } =
  require("@/components/OverviewText") as typeof import("@/components/OverviewText");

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

test("a new overview is measured again", async () => {
  const { rerender } = await render(<OverviewText text='A long overview' />);
  await measure("A long overview", 5);
  expect(showMore()).toBeOnTheScreen();

  await rerender(<OverviewText text='Short' />);
  await measure("Short", 1);
  expect(showMore()).toBeNull();
});
