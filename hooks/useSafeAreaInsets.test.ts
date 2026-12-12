import { renderHook } from "@testing-library/react-native";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { stubReactNative } from "@/test-utils/reactNative";
import { scaleSize } from "@/utils/scaleSize";
import { useSafeAreaInsets } from "./useSafeAreaInsets";

let mockTopInset = 0;
const mockOtherInsets = { left: 80, right: 80, bottom: 60 };

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({
    top: mockTopInset,
    ...mockOtherInsets,
  }),
}));

const renderedTabInsets = async () =>
  (await renderHook(() => useSafeAreaInsets({ reserveTVTabBar: true }))).result
    .current;

test.each([0, 60])(
  "floors an Apple TV inset of %i to the native tab bar",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: true });
    mockTopInset = topInset;

    expect(await renderedTabInsets()).toEqual({
      ...mockOtherInsets,
      top: scaleSize(TVOS_TAB_BAR_TOP_INSET),
    });
  },
);

test("preserves an Apple TV inset beyond the native tab bar floor", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 200;

  expect(await renderedTabInsets()).toEqual({ ...mockOtherInsets, top: 200 });
});

test("preserves all Apple TV insets outside manual tab layouts", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  mockTopInset = 60;

  expect((await renderHook(() => useSafeAreaInsets())).result.current).toEqual({
    ...mockOtherInsets,
    top: 60,
  });
});

test.each([20, 0])(
  "leaves an Android TV inset of %i unchanged",
  async (topInset) => {
    stubReactNative({ OS: "android", isTV: true });
    mockTopInset = topInset;

    expect(await renderedTabInsets()).toEqual({
      ...mockOtherInsets,
      top: topInset,
    });
  },
);

test.each([47, 0])(
  "leaves a non-TV iOS inset of %i unchanged",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: false });
    mockTopInset = topInset;

    expect(await renderedTabInsets()).toEqual({
      ...mockOtherInsets,
      top: topInset,
    });
  },
);
