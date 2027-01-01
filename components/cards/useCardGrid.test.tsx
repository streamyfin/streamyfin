import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render, renderHook, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { PixelRatio } from "react-native";
import { PageFrame } from "@/test-utils/pageFrame";
import { CARD_LAYOUTS } from "./CardData";
import { useCardGrid } from "./useCardGrid";

const mockWindow = { width: 430, height: 932, scale: 3, fontScale: 1 };

jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => mockWindow,
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  const { makeApi } = jest.requireActual("@/test-utils/jellyfinApi");
  // The cards build their image URLs from the api; nothing is requested.
  return { apiAtom: atom(makeApi()) };
});
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: () => {} }),
}));
// Navigation and the long-press sheet are not what is under test.
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => "",
  itemRouter: () => "",
}));
jest.mock("@/components/common/ItemActionSheetHost", () => ({
  ItemActionSheetHost: () => null,
}));
jest.mock("./Card", () => ({ Card: () => null }));

const MOVIE: BaseItemDto = {
  Id: "movie-1",
  Type: "Movie",
  Name: "Example Movie",
  ImageTags: { Primary: "poster-tag" },
  BackdropImageTags: [],
};

const fillWidthOf = async (columns: number, pageWidth?: number) => {
  const { result } = await renderHook(
    () => useCardGrid({ items: [MOVIE], columns }),
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        pageWidth ? (
          <PageFrame width={pageWidth} height={mockWindow.height}>
            {children}
          </PageFrame>
        ) : (
          children
        ),
    },
  );
  return new URL(result.current.data[0].imageUrl ?? "").searchParams.get(
    "fillWidth",
  );
};

afterEach(() => {
  Object.assign(mockWindow, { width: 430, height: 932 });
  jest.restoreAllMocks();
});

// Issue #2166: a grid sizes its cards by the column count, but the artwork was
// requested for the narrower row card whatever the grid drew.
describe("useCardGrid artwork size", () => {
  test("requests artwork for the width of its columns", async () => {
    jest.spyOn(PixelRatio, "get").mockReturnValue(3);

    // 430 points less the insets and the gutter, over two columns: 194 points.
    expect(await fillWidthOf(2)).toBe("600");
    // Over three: 126 points.
    expect(await fillWidthOf(3)).toBe("400");
  });

  test("sizes its cards on the page, not on a wider window", async () => {
    jest.spyOn(PixelRatio, "get").mockReturnValue(3);
    Object.assign(mockWindow, { width: 800, height: 834 });
    const inWindowOf800 = await fillWidthOf(6);

    mockWindow.width = 1210;

    expect(await fillWidthOf(6)).not.toBe(inWindowOf800);
    expect(await fillWidthOf(6, 800)).toBe(inWindowOf800);
  });
});

// The lists were given a new separator on each render, so every one on screen
// was mounted again.
test("gives the list the same row separator from one render to the next", async () => {
  const { result, rerender } = await renderHook(
    ({ columns }: { columns: number }) =>
      useCardGrid({ items: [MOVIE], columns }),
    { initialProps: { columns: 3 } },
  );
  const Separator = result.current.ItemSeparatorComponent;
  await rerender({ columns: 4 });

  expect(result.current.ItemSeparatorComponent).toBe(Separator);
  await render(<Separator />);
  expect(screen.root).toHaveStyle({ height: CARD_LAYOUTS.portrait.spacing });
});
