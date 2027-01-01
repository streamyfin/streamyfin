import { fireEvent, render, screen } from "@testing-library/react-native";
import {
  HeaderHeightContext,
  NavigationContext,
} from "expo-router/react-navigation";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { StatusBar, StyleSheet, Text, View } from "react-native";
import { ClearHeaderContext } from "@/hooks/useClearHeader";
import { stubReactNative } from "@/test-utils/reactNative";
import { scrolledPagesAtom } from "@/utils/atoms/scrolledPages";
import { ParallaxScrollView } from "./ParallaxPage";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

const HEADER = 116;
const PICTURE = 350;
const mockSetOptions = jest.fn();

const navigation = {
  setOptions: mockSetOptions,
  isFocused: () => true,
  addListener: () => () => {},
};

const page = (
  props: Partial<React.ComponentProps<typeof ParallaxScrollView>> = {},
) => (
  <NavigationContext.Provider value={navigation as never}>
    <HeaderHeightContext.Provider value={HEADER}>
      <ParallaxScrollView
        testID='page'
        headerHeight={PICTURE}
        {...props}
        headerImage={<View testID='picture' />}
      >
        <Text>Content</Text>
      </ParallaxScrollView>
    </HeaderHeightContext.Provider>
  </NavigationContext.Provider>
);
const show = (props?: Parameters<typeof page>[0]) => render(page(props));

const PAGE = "items/page-1";
/** The same under Android's clear header, which reads whether it is scrolled. */
const showOnAndroid = async (props?: Parameters<typeof page>[0]) => {
  stubReactNative({ OS: "android" });
  const store = createStore();
  const view = await render(page(props), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <ClearHeaderContext.Provider value={PAGE}>
          {children}
        </ClearHeaderContext.Provider>
      </Provider>
    ),
  });
  return { ...view, isScrolled: () => store.get(scrolledPagesAtom).has(PAGE) };
};
const scrollTo = (y: number) =>
  fireEvent.scroll(screen.getByTestId("page").children[0] as never, {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 400, height: 2000 },
      layoutMeasurement: { width: 400, height: 800 },
    },
  });
const pictureBox = () =>
  StyleSheet.flatten(screen.getByTestId("picture").parent?.props.style);

beforeEach(() => {
  jest.useFakeTimers();
  mockSetOptions.mockClear();
});
afterEach(() => jest.useRealTimers());

describe("ParallaxScrollView", () => {
  // The header's inset came with a page that had its data at hand and not with
  // one that loaded, and moved all of it by the header's height.
  test("iOS always insets the page, and the picture goes up by as much", async () => {
    stubReactNative({ OS: "ios" });
    await show();
    expect(
      (screen.getByTestId("page").children[0] as { props: object }).props,
    ).toMatchObject({ contentInsetAdjustmentBehavior: "automatic" });
    expect(pictureBox()).toMatchObject({
      height: PICTURE,
      marginTop: -HEADER,
    });
  });

  // Without a scroll event the offset stayed 0, and the picture lay lower than
  // its place until the page moved.
  test("the picture is in its place before the page has scrolled", async () => {
    stubReactNative({ OS: "ios" });
    await show();
    const [{ translateY }, { scale }] = pictureBox().transform as [
      { translateY: number },
      { scale: number },
    ];
    expect(translateY).toBeCloseTo(0);
    expect(scale).toBe(1);
  });

  test("Android's header hears of the scroll once the title is under it", async () => {
    const { isScrolled } = await showOnAndroid();
    await scrollTo(100);
    expect(isScrolled()).toBe(false);
    await scrollTo(PICTURE);
    expect(isScrolled()).toBe(true);
    await scrollTo(0);
    expect(isScrolled()).toBe(false);
  });

  // The picture is shorter on a phone held sideways, so the title is higher up.
  test("Android's header follows the title when the phone is turned", async () => {
    const { isScrolled, rerender } = await showOnAndroid();
    await scrollTo(100);
    expect(isScrolled()).toBe(false);
    await rerender(page({ headerHeight: 230 }));
    expect(isScrolled()).toBe(true);
    await rerender(page());
    expect(isScrolled()).toBe(false);
  });

  test("Android's clock is dark over a light picture, not on the shade after it", async () => {
    const setBarStyle = jest
      .spyOn(StatusBar, "setBarStyle")
      .mockImplementation(() => {});
    await showOnAndroid({ isClockOnLight: () => true });
    expect(setBarStyle).toHaveBeenLastCalledWith("dark-content");
    await scrollTo(PICTURE);
    expect(setBarStyle).toHaveBeenLastCalledWith("light-content");
    setBarStyle.mockRestore();
  });

  test("Android's clock follows the picture as the page scrolls", async () => {
    const setBarStyle = jest
      .spyOn(StatusBar, "setBarStyle")
      .mockImplementation(() => {});
    await showOnAndroid({ isClockOnLight: (shift) => shift < 20 });
    expect(setBarStyle).toHaveBeenLastCalledWith("dark-content");
    // The picture moves a quarter of the way.
    await scrollTo(120);
    expect(setBarStyle).toHaveBeenLastCalledWith("light-content");
    await scrollTo(0);
    expect(setBarStyle).toHaveBeenLastCalledWith("dark-content");
    setBarStyle.mockRestore();
  });

  // A white clock on a picture nobody measured could be white on white.
  test("Android darkens only a picture it can't tell the lightness of", async () => {
    await showOnAndroid();
    expect(screen.getByTestId("picture-clock-shade")).toBeTruthy();
    await screen.unmount();
    await showOnAndroid({ isClockOnLight: () => false });
    expect(screen.queryByTestId("picture-clock-shade")).toBeNull();
  });

  test("iOS keeps its picture and its clock as they are", async () => {
    stubReactNative({ OS: "ios" });
    const setBarStyle = jest
      .spyOn(StatusBar, "setBarStyle")
      .mockImplementation(() => {});
    await show({ isClockOnLight: () => true });
    await scrollTo(PICTURE);
    expect(setBarStyle).not.toHaveBeenCalledWith("dark-content");
    expect(screen.queryByTestId("picture-clock-shade")).toBeNull();
    setBarStyle.mockRestore();
  });

  test("the black fade makes way for the picture's color", async () => {
    await show();
    expect(screen.getByTestId("parallax-fade")).toBeTruthy();
    await screen.unmount();
    await show({ tint: { top: "#336655", bottom: "#112211" } });
    expect(screen.queryByTestId("parallax-fade")).toBeNull();
    expect(screen.getByTestId("parallax-tint")).toBeTruthy();
  });

  test("Android has no inset to make up for", async () => {
    stubReactNative({ OS: "android" });
    await show();
    expect(pictureBox().marginTop).toBeCloseTo(0);
  });

  // The stack asks for the top one already, and the same value again changes
  // nothing: the left one is what makes iOS apply it to a late page.
  test("asks for the header's soft blur once the page is in place", async () => {
    stubReactNative({ OS: "ios" });
    await show();
    jest.runOnlyPendingTimers();
    expect(mockSetOptions).toHaveBeenCalledWith({
      scrollEdgeEffects: { top: "soft", left: "soft" },
    });
  });
});
