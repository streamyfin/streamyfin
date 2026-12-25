import { act, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { SLIDESHOW_IMAGE_TRANSITION } from "@/constants/Values";
import ParallaxSlideShow from "./ParallaxSlideShow";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

const IMAGES = ["https://image.test/one.jpg", "https://image.test/two.jpg"];

const slideShow = () => (
  <ParallaxSlideShow
    data={[]}
    images={IMAGES}
    listHeader='Titles'
    renderItem={() => null}
    keyExtractor={String}
  />
);

/** The opacity the image is seen at, its own or that of a view around it. */
const opacityOf = (testID: string) => {
  let node = screen.queryByTestId(testID);
  while (node) {
    const opacity = StyleSheet.flatten(node.props.style)?.opacity;
    if (typeof opacity === "number") return opacity;
    node = node.parent;
  }
  return undefined;
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
});

// React Native's own Image has no disk cache left on iOS: ServerImage keeps one.
test("loads its images through ServerImage and moves to the next one", async () => {
  await render(slideShow());
  expect(screen.getByTestId(`image ${IMAGES[0]}`)).toBeTruthy();

  await act(async () => jest.advanceTimersByTime(6000));

  expect(screen.queryByTestId(`image ${IMAGES[0]}`)).toBeNull();
  expect(screen.getByTestId(`image ${IMAGES[1]}`)).toBeTruthy();
});

// Jest does not run a native-driven animation: the opacity it starts from is what shows here.
test("starts each image transparent, for the fade to bring it in", async () => {
  await render(slideShow());
  expect(opacityOf(`image ${IMAGES[0]}`)).toBe(0);

  await act(async () => jest.advanceTimersByTime(6000));

  expect(opacityOf(`image ${IMAGES[1]}`)).toBe(0);
});

// React Native's own Image fades a late one in on Android and never on iOS.
test.each([
  ["android", SLIDESHOW_IMAGE_TRANSITION],
  ["ios", undefined],
] as const)("fades a late image in as before on %s", async (os, expected) => {
  jest.replaceProperty(Platform, "OS", os);
  await render(slideShow());

  expect(screen.getByTestId(`image ${IMAGES[0]}`).props.transition).toEqual(
    expected,
  );
});

test("says in the user's language that nothing was found", async () => {
  await render(slideShow());
  expect(screen.getByText("common.no_results")).toBeTruthy();
});
