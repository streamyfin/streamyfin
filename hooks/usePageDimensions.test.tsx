import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderHook } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { PageFrame } from "@/test-utils/pageFrame";
import { usePageDimensions } from "./usePageDimensions";

const mockWindow = { width: 1210, height: 834, scale: 2, fontScale: 1 };

jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => mockWindow,
}));

const pageOf = async (frame?: { width: number; height: number }) => {
  const { result } = await renderHook(() => usePageDimensions(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      frame ? <PageFrame {...frame}>{children}</PageFrame> : children,
  });
  return result.current;
};

beforeEach(() => {
  Object.assign(mockWindow, { width: 1210, height: 834 });
});

describe("usePageDimensions", () => {
  test("is as wide as the page, not as the window beside it", async () => {
    expect(await pageOf({ width: 800, height: 700 })).toEqual({
      width: 800,
      height: 834,
      scale: 2,
      fontScale: 1,
    });
  });

  // The window has its new size before the page is measured again.
  test("never goes past the window while the iPad turns", async () => {
    Object.assign(mockWindow, { width: 834, height: 1210 });

    expect((await pageOf({ width: 1210, height: 834 })).width).toBe(834);
  });

  test("is the window's width when the page takes all of it", async () => {
    expect((await pageOf({ width: 1210, height: 834 })).width).toBe(1210);
  });

  test("is the window's size where nothing measures the page", async () => {
    expect(await pageOf()).toEqual(mockWindow);
  });
});

const ROOT = join(__dirname, "..");

/** What reads the window on purpose, and why. A page is not one of them. */
const WINDOW_READERS = [
  // Sheets, as tall as the window allows.
  "components/DownloadItem.tsx",
  "components/GlobalModal.tsx",
  "components/filters/FilterSheetContent.tsx",
  "components/login/QuickConnectCodeModal.tsx",
  "components/seerr/RequestModal.tsx",
  // Compares the window with the tab it measures.
  "components/music/MiniPlayerTabContent.tsx",
  // A sheet's height.
  "components/music/PlaylistSortSheet.tsx",
  // In Android's header, where nothing measures the page.
  "components/search/HeaderSearchField.tsx",
  // Draws the subtitles at the player's size, which is the whole screen.
  "components/settings/SubtitlePreview.tsx",
  // Reads the text size alone.
  "components/settings/rows/RowFrame.tsx",
  // The full screen player.
  "components/video-player/controls/Controls.tsx",
  "components/video-player/controls/GestureOverlay.tsx",
];

/** `.tv.` files, and the `TV` components: a TV page is always the window. */
const isTvFile = (path: string) =>
  path.includes(".tv.") || /(^|\/)TV[^/]*$/.test(path);

const sourcesIn = (folder: string): string[] =>
  readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      // A hidden folder holds no source. The lint specs write their probes in
      // components/**/.lint-probe-* and remove them, in another worker, while
      // this scan runs: it failed on ENOENT, or counted a probe as a reader.
      return entry.name.startsWith(".") ? [] : sourcesIn(path);
    }
    return /\.tsx?$/.test(path) && !path.includes(".test.") ? [path] : [];
  });

test("a page reads its own size: only these files read the window's", () => {
  const readers = ["app/(auth)/(tabs)", "components"]
    .flatMap(sourcesIn)
    .filter((path) => !isTvFile(path))
    .filter((path) =>
      readFileSync(join(ROOT, path), "utf8").includes("useWindowDimensions"),
    );

  expect(readers.sort()).toEqual([...WINDOW_READERS].sort());
});
