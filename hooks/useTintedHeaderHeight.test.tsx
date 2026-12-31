import { renderHook } from "@testing-library/react-native";
import {
  LANDSCAPE_HEADER_HEIGHT,
  TINTED_HEADER_HEIGHT,
} from "@/constants/TintedPage";
import { useTintedHeaderHeight } from "./useTintedHeaderHeight";

let mockPage = { width: 0, height: 0 };
jest.mock("@/hooks/usePageDimensions", () => ({
  usePageDimensions: () => mockPage,
}));

const heightOn = async (width: number, height: number) => {
  mockPage = { width, height };
  return (await renderHook(() => useTintedHeaderHeight())).result.current;
};

describe("useTintedHeaderHeight", () => {
  test("is the same on every phone held upright", async () => {
    expect(await heightOn(375, 667)).toBe(TINTED_HEADER_HEIGHT);
    expect(await heightOn(440, 956)).toBe(TINTED_HEADER_HEIGHT);
  });

  test("is lower on a phone on its side", async () => {
    expect(await heightOn(874, 402)).toBe(LANDSCAPE_HEADER_HEIGHT);
  });

  // It was that of a phone on its side: a strip across a wide page.
  test("grows with an iPad's page, and leaves room under it", async () => {
    expect(await heightOn(834, 1194)).toBe(417);
    const onItsSide = await heightOn(1194, 834);
    expect(onItsSide).toBeGreaterThan(TINTED_HEADER_HEIGHT);
    expect(onItsSide).toBeLessThan(834 * 0.6);
  });
});
