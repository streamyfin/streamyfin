import { act, fireEvent, screen } from "@testing-library/react-native";
import { router, Stack } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import { ScrollView, StyleSheet, Text } from "react-native";
import { HEADER_FILL, HEADER_ROW_HEIGHT } from "@/constants/Header";
import { useClearHeader } from "@/hooks/useClearHeader";
import { stubReactNative } from "@/test-utils/reactNative";

// The unit config maps expo-router to a stub with no navigators; this spec
// renders a real stack, so it takes the package itself.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));
jest.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
jest.mock("@/hooks/useAppRouter", () => {
  const { useRouter } = jest.requireActual("expo-router/build/index");
  return { __esModule: true, default: useRouter };
});
jest.mock("@/hooks/useSafeAreaInsets", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));

const Page = ({ name }: { name: string }) => {
  const { inset, onScroll, refreshOffset } = useClearHeader();
  return (
    <ScrollView testID={name} onScroll={onScroll}>
      <Text>{`${name} ${inset} ${refreshOffset}`}</Text>
    </ScrollView>
  );
};

/** A stack of two pages. The header reads the platform as it loads. */
const openStack = async () => {
  stubReactNative({ OS: "android" });
  // Expo Router's testing library has loaded its own stand-in, without hooks.
  Object.assign(
    require("react-native-reanimated"),
    jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  );
  const { clearHeaderStack } =
    require("./ClearHeader") as typeof import("./ClearHeader");
  await renderRouter(
    {
      _layout: () => (
        <Stack
          screenLayout={clearHeaderStack.screenLayout}
          screenOptions={clearHeaderStack.screenOptions}
        >
          <Stack.Screen name='index' options={{ title: "Library" }} />
          <Stack.Screen name='movies' options={{ title: "Movies" }} />
        </Stack>
      ),
      index: () => <Page name='library' />,
      movies: () => <Page name='movies' />,
    },
    { initialUrl: "/" },
  );
};

const scroll = (page: string, y: number) =>
  fireEvent.scroll(screen.getByTestId(page), {
    nativeEvent: { contentOffset: { x: 0, y } },
  });

test("an Android page starts below its header, and lies behind it", async () => {
  await openStack();
  const inset = 24 + HEADER_ROW_HEIGHT;
  expect(screen.getByText(`library ${inset} ${inset}`)).toBeTruthy();
});

test("the clock gets its shade while the page is scrolled", async () => {
  await openStack();
  expect(screen.queryByTestId("clock-shade")).toBeNull();
  await scroll("library", 200);
  expect(screen.getByTestId("clock-shade")).toBeTruthy();
  await scroll("library", 0);
  expect(screen.queryByTestId("clock-shade")).toBeNull();
});

test("the back button has its fill, and only where there is a page to go back to", async () => {
  await openStack();
  expect(screen.queryByLabelText("common.back")).toBeNull();
  await act(async () => router.push("/movies" as never));
  const back = screen.getByLabelText("common.back");
  expect(StyleSheet.flatten(back.props.style)).toMatchObject({
    height: HEADER_FILL.height,
    minWidth: HEADER_FILL.leadingWidth,
  });
});

test("the title leaves with the top of its page, and comes back with it", async () => {
  await openStack();
  const opacity = () =>
    StyleSheet.flatten(screen.getByText("Library").props.style).opacity;
  expect(opacity()).toBe(1);
  await scroll("library", 200);
  expect(opacity()).toBe(0);
  await scroll("library", 0);
  expect(opacity()).toBe(1);
});
