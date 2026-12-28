import { renderHook } from "@testing-library/react-native";
import { HeaderHeightContext } from "expo-router/react-navigation";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { CHIP_ROW_HEIGHT } from "@/components/common/ChipRow";
import { useChipTabsInset } from "./useChipTabsInset";

const HEADER_HEIGHT = 116;

const insetOn = async (os: typeof Platform.OS, headerHeight?: number) => {
  jest.replaceProperty(Platform, "OS", os);
  const { result } = await renderHook(() => useChipTabsInset(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <HeaderHeightContext value={headerHeight}>{children}</HeaderHeightContext>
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

test("starts the chips at the top of the page on Android", async () => {
  expect(await insetOn("android", HEADER_HEIGHT)).toEqual({
    top: 0,
    bottom: CHIP_ROW_HEIGHT,
  });
});

test("starts the chips at the top without a header", async () => {
  expect(await insetOn("ios")).toEqual({ top: 0, bottom: CHIP_ROW_HEIGHT });
});
