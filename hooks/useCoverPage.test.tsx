import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { HEADER_ROW_HEIGHT } from "@/constants/Header";
import { ClearHeaderContext } from "@/hooks/useClearHeader";
import { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";
import { apiAtom } from "@/utils/atoms/api";
import { scrolledPagesAtom } from "@/utils/atoms/scrolledPages";
import { useCoverPage } from "./useCoverPage";

const HEADER = 100;
const TOP_HEIGHT = 400;
const PAGE = "music/album-1";

jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("expo-router/react-navigation", () => ({
  useHeaderHeight: () => 100,
}));
jest.mock("@/hooks/useSafeAreaInsets", () => ({
  useSafeAreaInsets: () => ({ top: 50, bottom: 0, left: 0, right: 0 }),
  useAdjustedListBottomInset: () => 0,
}));
let mockPage = { width: 400, height: 800 };
jest.mock("@/hooks/usePageDimensions", () => ({
  usePageDimensions: () => mockPage,
}));
const mockColorUrls: (string | null)[] = [];
jest.mock("@/hooks/useMiniPlayerTint", () => ({
  useArtworkColor: (url: string | null) => {
    mockColorUrls.push(url);
    return "#112233";
  },
}));

const album = { Id: "a1", Name: "Golden Hour", ImageTags: { Primary: "t1" } };

const setup = async (item: BaseItemDto = album, cover?: BaseItemDto) => {
  const store = createStore();
  store.set(apiAtom, makeApi());
  const hook = await renderHook(() => useCoverPage(item, cover), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <ClearHeaderContext.Provider
          value={Platform.OS === "android" ? PAGE : null}
        >
          {children}
        </ClearHeaderContext.Provider>
      </Provider>
    ),
  });
  type Page = ReturnType<typeof useCoverPage>;
  await act(async () =>
    hook.result.current.topProps.onLayout({
      nativeEvent: { layout: { height: TOP_HEIGHT } },
    } as Parameters<Page["topProps"]["onLayout"]>[0]),
  );
  const scrollTo = (y: number) =>
    act(async () =>
      hook.result.current.listProps.onScroll({
        nativeEvent: { contentOffset: { y } },
      } as Parameters<Page["listProps"]["onScroll"]>[0]),
    );
  return {
    ...hook,
    scrollTo,
    isScrolled: () => store.get(scrolledPagesAtom).has(PAGE),
    /** Scrolls an iPhone's list this far from where it rests under the header. */
    scrollBy: (distance: number) => scrollTo(distance - HEADER),
  };
};

beforeEach(() => {
  stubReactNative();
  mockPage = { width: 400, height: 800 };
  mockColorUrls.length = 0;
});

describe("useCoverPage", () => {
  test("names the page once its own title is under the header", async () => {
    const { result, scrollBy } = await setup();
    await scrollBy(40);
    expect(result.current.headerOptions.title).toBe("");

    await scrollBy(TOP_HEIGHT + 1);
    expect(result.current.headerOptions.title).toBe("Golden Hour");
  });

  // iOS blurs the cover under the clock and the buttons. Android has no such
  // blur, so the name stays out and the clock gets its shade.
  test("on Android the header stays clear and nameless, and hears of the scroll", async () => {
    stubReactNative({ OS: "android" });
    const { result, scrollTo, isScrolled } = await setup();
    expect(result.current.topProps.paddingTop).toBe(50 + HEADER_ROW_HEIGHT);
    await scrollTo(0);
    expect(isScrolled()).toBe(false);

    await scrollTo(TOP_HEIGHT + 1);
    expect(isScrolled()).toBe(true);
    expect(result.current.headerOptions).toMatchObject({
      title: "",
      headerTransparent: true,
      headerStyle: { backgroundColor: "transparent" },
    });
  });

  test("takes the picture and its color from another item, the name never", async () => {
    const { result } = await setup({ Id: "artist", Name: "Mira Sol" }, album);

    expect(result.current.topProps.name).toBe("Mira Sol");
    expect(result.current.topProps.imageUrl).toContain("/Items/a1/");
    expect(mockColorUrls.at(-1)).toContain("/Items/a1/");
    expect(result.current.topProps.color).toBe("#112233");
  });

  test("reads the color from the same image when the page changes width", async () => {
    const { result, rerender } = await setup();
    const drawn = result.current.topProps.imageUrl;
    mockPage = { width: 1000, height: 1200 };
    await rerender({});

    expect(result.current.topProps.imageUrl).not.toBe(drawn);
    expect(new Set(mockColorUrls).size).toBe(1);
  });
});
