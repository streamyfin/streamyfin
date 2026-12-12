import { renderHook } from "@testing-library/react-native";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/TVSizes";
import { stubReactNative } from "@/test-utils/reactNative";
import { scaleSize } from "@/utils/scaleSize";
import { useTVHomeTopInset } from "./useTVHomeTopInset";

let mockTopInset = 0;

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({
    top: mockTopInset,
    right: 0,
    bottom: 0,
    left: 0,
  }),
}));

const renderedTopInset = async () =>
  (await renderHook(() => useTVHomeTopInset())).result.current;

test.each([0, 60])(
  "floors an Apple TV inset of %i to the native tab bar",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: true });
    mockTopInset = topInset;

    expect(await renderedTopInset()).toBe(scaleSize(TVOS_TAB_BAR_TOP_INSET));
  },
);

test("preserves an Apple TV inset beyond the native tab bar floor", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 200;

  expect(await renderedTopInset()).toBe(200);
});

test.each([20, 0])(
  "leaves an Android TV inset of %i unchanged",
  async (topInset) => {
    stubReactNative({ OS: "android", isTV: true });
    mockTopInset = topInset;

    expect(await renderedTopInset()).toBe(topInset);
  },
);

test.each([47, 0])(
  "leaves a non-TV iOS inset of %i unchanged",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: false });
    mockTopInset = topInset;

    expect(await renderedTopInset()).toBe(topInset);
  },
);
