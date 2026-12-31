import { fireEvent, render, screen } from "@testing-library/react-native";
import {
  HeaderHeightContext,
  NavigationContext,
} from "expo-router/react-navigation";
import { StatusBar, StyleSheet, Text, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { stubReactNative } from "@/test-utils/reactNative";
import type { HeaderBackingState } from "./common/HeaderBacking";
import { ParallaxScrollView } from "./ParallaxPage";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ back: () => {} }),
}));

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
const scrollTo = (
  y: number,
  scrollView = screen.getByTestId("page").children[0],
) =>
  fireEvent.scroll(scrollView as never, {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 400, height: 2000 },
      layoutMeasurement: { width: 400, height: 800 },
    },
  });
const header = (backgroundColor: string) => ({
  headerStyle: { backgroundColor },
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

  test("Android's header turns black once the title is under it", async () => {
    stubReactNative({ OS: "android" });
    await show({ headerOverPicture: true });
    expect(mockSetOptions).toHaveBeenLastCalledWith(header("transparent"));
    await scrollTo(PICTURE);
    expect(mockSetOptions).toHaveBeenLastCalledWith(header(Colors.black));
    await scrollTo(0);
    expect(mockSetOptions).toHaveBeenLastCalledWith(header("transparent"));
  });

  // The picture is shorter on a phone held sideways, so the title is higher up.
  test("Android's header follows the title when the phone is turned", async () => {
    stubReactNative({ OS: "android" });
    const { rerender } = await show({ headerOverPicture: true });
    await scrollTo(100);
    expect(mockSetOptions).toHaveBeenLastCalledWith(header("transparent"));
    await rerender(page({ headerOverPicture: true, headerHeight: 230 }));
    expect(mockSetOptions).toHaveBeenLastCalledWith(header(Colors.black));
    await rerender(page({ headerOverPicture: true }));
    expect(mockSetOptions).toHaveBeenLastCalledWith(header("transparent"));
  });

  // On the black header it would show the page that passes behind.
  test("Android's pill behind the buttons goes as the header turns black", async () => {
    stubReactNative({ OS: "android" });
    const headerBacking = {
      target: { current: null },
      opacity: { value: 1 },
    } as unknown as HeaderBackingState;
    await show({ headerOverPicture: true, headerBacking });
    expect(headerBacking.opacity.value).toBe(1);
    const { headerLeft } = mockSetOptions.mock.calls
      .map(([options]) => options)
      .find((options) => options.headerLeft);
    expect(headerLeft({ canGoBack: true })).toBeTruthy();
    expect(headerLeft({ canGoBack: false })).toBeNull();
    // The page is inside what the pill blurs.
    const [target] = screen.getByTestId("page").children;
    await scrollTo(
      PICTURE,
      (target as unknown as { children: [never] }).children[0],
    );
    expect(headerBacking.opacity.value).toBe(0);
  });

  test("Android's clock is dark over a light picture, not on the black header", async () => {
    stubReactNative({ OS: "android" });
    const setBarStyle = jest
      .spyOn(StatusBar, "setBarStyle")
      .mockImplementation(() => {});
    await show({ headerOverPicture: true, isClockOnLight: () => true });
    expect(setBarStyle).toHaveBeenLastCalledWith("dark-content");
    await scrollTo(PICTURE);
    expect(setBarStyle).toHaveBeenLastCalledWith("light-content");
    setBarStyle.mockRestore();
  });

  test("Android's clock follows the picture as the page scrolls", async () => {
    stubReactNative({ OS: "android" });
    const setBarStyle = jest
      .spyOn(StatusBar, "setBarStyle")
      .mockImplementation(() => {});
    await show({
      headerOverPicture: true,
      isClockOnLight: (shift) => shift < 20,
    });
    expect(setBarStyle).toHaveBeenLastCalledWith("dark-content");
    // The picture moves a quarter of the way.
    await scrollTo(120);
    expect(setBarStyle).toHaveBeenLastCalledWith("light-content");
    await scrollTo(0);
    expect(setBarStyle).toHaveBeenLastCalledWith("dark-content");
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
