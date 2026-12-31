import { act, renderHook, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { apiAtom } from "@/utils/atoms/api";
import { downloadBytes } from "@/utils/downloadBytes";
import { type LuminanceMap, pngLuminanceMap } from "@/utils/pngLuminances";
import { isLightBehindClock, useIsClockOnLight } from "./useIsClockOnLight";

jest.mock("@/hooks/useSafeAreaInsets", () => ({
  useSafeAreaInsets: () => ({ top: 50, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/utils/downloadBytes", () => ({ downloadBytes: jest.fn() }));
jest.mock("@/utils/pngLuminances", () => ({ pngLuminanceMap: jest.fn() }));

const [LIGHT, DARK] = [0.9, 0.05];
const BOX = { width: 400, height: 400 };
/** A picture as wide as it is drawn on both sides of the box: 80 by 40, 10 points a pixel. */
const picture = (
  luminanceAt: (x: number, y: number) => number,
): LuminanceMap => ({
  width: 80,
  luminances: Array.from({ length: 80 * 40 }, (_, at) =>
    luminanceAt((at % 80) * 10 - 200, Math.floor(at / 80) * 10),
  ),
});
const read = (map: LuminanceMap) => isLightBehindClock(map, BOX, 50);

describe("isLightBehindClock", () => {
  test("looks at the ends of the status bar only", () => {
    expect(read(picture(() => LIGHT))).toBe(true);
    expect(read(picture(() => DARK))).toBe(false);
    // Light under the bar, and in the middle where nothing is written.
    expect(read(picture((_, y) => (y >= 50 ? LIGHT : DARK)))).toBe(false);
    expect(read(picture((x) => (x > 80 && x < 320 ? LIGHT : DARK)))).toBe(
      false,
    );
  });

  test("leaves out the sides the page cuts off", () => {
    expect(read(picture((x) => (x < 0 || x >= 400 ? LIGHT : DARK)))).toBe(
      false,
    );
  });

  // White at the top and dark under it: the dark part comes with a scroll.
  test("follows the picture as it moves up", () => {
    const map = picture((_, y) => (y < 50 ? LIGHT : DARK));
    expect(isLightBehindClock(map, BOX, 50, 0)).toBe(true);
    expect(isLightBehindClock(map, BOX, 50, 40)).toBe(false);
  });

  test("a picture that is light at one end only keeps the white clock", () => {
    expect(read(picture((x) => (x < 60 ? LIGHT : DARK)))).toBe(false);
  });
});

describe("useIsClockOnLight", () => {
  const item = {
    Id: "movie",
    Type: "Movie" as const,
    BackdropImageTags: ["tag"],
  };
  const withBlurhash = {
    ...item,
    ImageBlurHashes: { Backdrop: { tag: "LEHV6nWB2yk8" } },
  };
  const use = (
    options: Partial<Parameters<typeof useIsClockOnLight>[3]> = {},
    shown: typeof item = item,
  ) =>
    renderHook(
      () =>
        useIsClockOnLight(shown, "backdrop", BOX, {
          enabled: true,
          ...options,
        }),
      { wrapper: QueryWrapper },
    );

  beforeEach(() => {
    jest.mocked(downloadBytes).mockReset().mockResolvedValue(new Uint8Array());
    jest
      .mocked(pngLuminanceMap)
      .mockReset()
      .mockReturnValue(picture(() => LIGHT));
    getDefaultStore().set(apiAtom, makeApi());
  });

  test("Android asks for a small PNG and says a white picture is light", async () => {
    stubReactNative({ OS: "android" });
    let arrive = (_: Uint8Array<ArrayBuffer>) => {};
    jest
      .mocked(downloadBytes)
      .mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    const { result } = await use();
    await act(async () => result.current.onDisplay());
    expect(result.current.isClockOnLight(0)).toBe(false);
    await act(async () => arrive(new Uint8Array()));
    await waitFor(() => expect(result.current.isClockOnLight(0)).toBe(true));
    const [url] = jest.mocked(downloadBytes).mock.calls[0];
    expect(url).toContain("fillWidth=100");
    expect(url).toContain("format=Png");
  });

  // It may still load, or fail, and the page behind it is black.
  test("the clock stays white until the picture shows", async () => {
    stubReactNative({ OS: "android" });
    const { result } = await use();
    await waitFor(() => expect(pngLuminanceMap).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.isClockOnLight(0)).toBe(false);
    await act(async () => result.current.onDisplay());
    await waitFor(() => expect(result.current.isClockOnLight(0)).toBe(true));
  });

  // The picture's blurhash is as light, and stays when the picture fails.
  test("the clock does not wait for the picture over its blurhash", async () => {
    stubReactNative({ OS: "android" });
    const { result } = await use({ showsBlurhash: true }, withBlurhash);
    await waitFor(() => expect(result.current.isClockOnLight(0)).toBe(true));
  });

  test("the clock waits where no blurhash is drawn, or there is none", async () => {
    stubReactNative({ OS: "android" });
    const notDrawn = await use({}, withBlurhash);
    const none = await use({ showsBlurhash: true });
    await waitFor(() => expect(pngLuminanceMap).toHaveBeenCalled());
    await act(async () => {});
    expect(notDrawn.result.current.isClockOnLight(0)).toBe(false);
    expect(none.result.current.isClockOnLight(0)).toBe(false);
  });

  // An episode picked in the season's row: Android keeps the old picture until
  // the new one is in, and draws no blurhash over it.
  describe("another item in the same page", () => {
    const episode = (tag: string | null) => ({
      Id: `episode-${tag}`,
      Type: "Episode" as const,
      BackdropImageTags: tag ? [tag] : [],
      ImageBlurHashes: tag ? { Backdrop: { [tag]: "LEHV6nWB2yk8" } } : {},
    });
    const start = async (first: string) => {
      stubReactNative({ OS: "android" });
      jest
        .mocked(downloadBytes)
        .mockImplementation(async (url) =>
          Uint8Array.of(String(url).includes("light") ? 1 : 0),
        );
      jest
        .mocked(pngLuminanceMap)
        .mockImplementation(([isLight]) =>
          picture(() => (isLight ? LIGHT : DARK)),
        );
      const page = await renderHook(
        ({ tag }: { tag: string | null }) =>
          useIsClockOnLight(episode(tag), "backdrop", BOX, {
            enabled: true,
            showsBlurhash: true,
          }),
        {
          wrapper: QueryWrapper,
          initialProps: { tag: first } as { tag: string | null },
        },
      );
      await act(async () => page.result.current.onDisplay());
      const isDark = () => page.result.current.isClockOnLight(0);
      const pick = async (tag: string | null) => {
        await page.rerender({ tag });
        // Its small copy is in before the picture.
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      };
      const display = () => act(async () => page.result.current.onDisplay());
      return { isDark, pick, display };
    };

    test("the clock stays white over the dark picture until the light one shows", async () => {
      const { isDark, pick, display } = await start("dark");
      await pick("light");
      expect(isDark()).toBe(false);
      await display();
      expect(isDark()).toBe(true);
    });

    test("the clock stays dark over the light picture until the dark one shows", async () => {
      const { isDark, pick, display } = await start("light");
      await waitFor(() => expect(isDark()).toBe(true));
      await pick("dark");
      expect(isDark()).toBe(true);
      await display();
      expect(isDark()).toBe(false);
    });

    test("an item without a picture takes the old one away", async () => {
      const { isDark, pick } = await start("dark");
      await pick(null);
      expect(isDark()).toBe(false);
      await pick("light");
      await waitFor(() => expect(isDark()).toBe(true));
    });
  });

  test("a picture that can't be read keeps the white clock", async () => {
    stubReactNative({ OS: "android" });
    jest.mocked(downloadBytes).mockRejectedValue(new Error("offline"));
    const { result } = await use();
    await act(async () => result.current.onDisplay());
    await waitFor(() => expect(downloadBytes).toHaveBeenCalled());
    expect(result.current.isClockOnLight(0)).toBe(false);
  });

  test("asks nothing on iOS, nor for a saved picture", async () => {
    stubReactNative({ OS: "ios" });
    await use();
    stubReactNative({ OS: "android" });
    await use({ enabled: false });
    expect(downloadBytes).not.toHaveBeenCalled();
  });
});
