import { renderHook } from "@testing-library/react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { HEADER_ROW_HEIGHT } from "@/constants/Header";
import { ClearHeaderContext } from "@/hooks/useClearHeader";
import { useChipTabsInset } from "./useChipTabsInset";

const HEADER_HEIGHT = 116;

const STATUS_BAR = 24;
jest.mock("@/hooks/useSafeAreaInsets", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));

const insetOn = async (
  os: typeof Platform.OS,
  headerHeight?: number,
  page: string | null = null,
) => {
  jest.replaceProperty(Platform, "OS", os);
  const { result } = await renderHook(() => useChipTabsInset(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ClearHeaderContext.Provider value={page}>
        <HeaderHeightContext value={headerHeight}>
          {children}
        </HeaderHeightContext>
      </ClearHeaderContext.Provider>
    ),
  });
  return result.current;
};

afterEach(() => jest.restoreAllMocks());

// The iOS header is transparent, with the page under it.
test("starts the chips below the header on iOS", async () => {
  expect(await insetOn("ios", HEADER_HEIGHT)).toEqual({
    top: HEADER_HEIGHT,
    bottom: HEADER_HEIGHT + CHIP_ROW_HEIGHT,
  });
});

test("starts the chips below the clear header on Android", async () => {
  expect(await insetOn("android", HEADER_HEIGHT, "music-1")).toEqual({
    top: STATUS_BAR + HEADER_ROW_HEIGHT,
    bottom: STATUS_BAR + HEADER_ROW_HEIGHT + CHIP_ROW_HEIGHT,
  });
});

test("starts the chips at the top without a header", async () => {
  expect(await insetOn("ios")).toEqual({ top: 0, bottom: CHIP_ROW_HEIGHT });
});
