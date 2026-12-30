import { fireEvent, render, screen } from "@testing-library/react-native";
import {
  HeaderHeightContext,
  NavigationContext,
} from "expo-router/react-navigation";
import { StyleSheet, Text, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { stubReactNative } from "@/test-utils/reactNative";
import { ParallaxScrollView } from "./ParallaxPage";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

const HEADER = 116;
const PICTURE = 350;
const mockSetOptions = jest.fn();

const page = (
  props: Partial<React.ComponentProps<typeof ParallaxScrollView>> = {},
) => (
  <NavigationContext.Provider value={{ setOptions: mockSetOptions } as never}>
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
const scrollTo = (y: number) =>
  fireEvent.scroll(screen.getByTestId("page").children[0] as never, {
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

  // The clock and the header's icons are white, on a white picture too.
  test("shades the top of a picture that goes under the header", async () => {
    await show();
    expect(screen.queryByTestId("parallax-shade")).toBeNull();
    await screen.unmount();
    await show({ headerOverPicture: true });
    const { height } = StyleSheet.flatten(
      screen.getByTestId("parallax-shade").props.style,
    );
    expect(height).toBeGreaterThan(HEADER);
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
