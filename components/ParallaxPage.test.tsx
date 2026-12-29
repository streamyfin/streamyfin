import { render, screen } from "@testing-library/react-native";
import {
  HeaderHeightContext,
  NavigationContext,
} from "expo-router/react-navigation";
import { StyleSheet, Text, View } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { ParallaxScrollView } from "./ParallaxPage";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

const HEADER = 116;
const PICTURE = 350;
const mockSetOptions = jest.fn();

const show = () =>
  render(
    <NavigationContext.Provider value={{ setOptions: mockSetOptions } as never}>
      <HeaderHeightContext.Provider value={HEADER}>
        <ParallaxScrollView
          headerHeight={PICTURE}
          headerImage={<View testID='picture' />}
        >
          <Text>Content</Text>
        </ParallaxScrollView>
      </HeaderHeightContext.Provider>
    </NavigationContext.Provider>,
  );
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
    expect(pictureBox()).toMatchObject({
      height: PICTURE,
      marginTop: -HEADER,
    });
  });

  test("Android has no inset to make up for", async () => {
    stubReactNative({ OS: "android" });
    await show();
    expect(pictureBox().marginTop).toBeCloseTo(0);
  });

  test("asks for the header's soft blur once the page is in place", async () => {
    stubReactNative({ OS: "ios" });
    await show();
    jest.runOnlyPendingTimers();
    expect(mockSetOptions).toHaveBeenCalledWith({
      scrollEdgeEffects: expect.objectContaining({ top: "soft" }),
    });
  });
});
