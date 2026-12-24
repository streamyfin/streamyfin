import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { PixelRatio } from "react-native";
import { fakeFiles } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";

// The Live Activity only exists on the iPhone and the iPad.
stubReactNative({ OS: "ios", isTV: false });
jest.mock("@/modules", () => ({
  BackgroundDownloader: {
    // The native side hands back a plain path, not a file:// URI.
    getLiveActivityDirectory: () => "/app-group/LiveActivity",
  },
}));

// liveActivity.ts reads Platform when it loads, so it is required after the stub above.
const { buildDownloadActivityMetadata } =
  require("./liveActivity") as typeof import("./liveActivity");

const api = makeApi();
const t = ((key: string) => key) as unknown as TFunction;

const stage = (item: BaseItemDto) =>
  buildDownloadActivityMetadata({ item, api, t });

beforeEach(() => {
  fakeFiles.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the poster staged for the download Live Activity", () => {
  // iOS draws a grey box in place of an image taller than this. Its log gives the limit in pixels:
  // 384 on a 2x screen, 576 on a 3x one.
  const IOS_MAX_IMAGE_HEIGHT_POINTS = 192;
  // PosterView on the lock screen, in DownloadActivityWidget.swift.
  const DRAWN_HEIGHT_POINTS = 90;

  test.each([2, 3])(
    "is sharp and no taller than iOS accepts on a %dx screen",
    async (scale) => {
      jest
        .spyOn(PixelRatio, "getPixelSizeForLayoutSize")
        .mockImplementation((size) => Math.round(size * scale));

      await stage({
        Id: "movie-1",
        Type: "Movie",
        ImageTags: { Primary: "tag-1" },
      });

      // Bound by its height alone, so a poster of any shape stays under the limit.
      const { searchParams } = new URL(fakeFiles.downloads()[0].url);
      expect(searchParams.has("fillWidth")).toBe(false);
      const height = Number(searchParams.get("fillHeight"));
      expect(height).toBeGreaterThanOrEqual(DRAWN_HEIGHT_POINTS * scale);
      expect(height).toBeLessThanOrEqual(IOS_MAX_IMAGE_HEIGHT_POINTS * scale);
    },
  );

  // The widget extension loads the poster by the name it is handed, so a real id has to give
  // the name it always gave.
  test.each([
    ["a plain id", "0a1B2c3d4e5f60718293a4b5c6d7e8f9"],
    ["an id in the dashed GUID form", "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9"],
  ])("is named after the item, given %s", async (_label, id) => {
    const metadata = await stage({
      Id: id,
      Type: "Movie",
      Name: "Some Movie",
      ImageTags: { Primary: "tag-1" },
    });

    expect(fakeFiles.downloads()).toEqual([
      {
        url: `https://jellyfin.example.com/Items/${id}/Images/Primary?fillHeight=300&quality=90&tag=tag-1`,
        destination: `file:///app-group/LiveActivity/${id}.jpg`,
      },
    ]);
    expect(metadata?.posterFileName).toBe(`${id}.jpg`);
  });

  // The item id is the server's to choose, for every item type, and the write overwrites what
  // is already there. A separator or a parent-directory segment in it used to steer the poster
  // out of the Live Activity directory and onto another file.
  test.each<[string, BaseItemDto, string]>([
    [
      "a parent-directory prefix",
      { Id: "../../Documents/x", Type: "Movie" },
      "______Documents_x.jpg",
    ],
    ["a nested path", { Id: "sub/dir", Type: "Movie" }, "sub_dir.jpg"],
    ["a backslash", { Id: "sub\\dir", Type: "Movie" }, "sub_dir.jpg"],
    ["only a parent directory", { Id: "..", Type: "Movie" }, "__.jpg"],
    [
      "a path, on an episode",
      { Id: "../escape", Type: "Episode", SeriesId: "series-1" },
      "___escape.jpg",
    ],
    [
      "a path, on another item type",
      { Id: "../escape", Type: "Video" },
      "___escape.jpg",
    ],
  ])(
    "is a plain file in the Live Activity directory when the item id has %s",
    async (_label, item, name) => {
      const metadata = await stage({
        ...item,
        ImageTags: { Primary: "tag-1" },
      });

      expect(
        fakeFiles.downloads().map((download) => download.destination),
      ).toEqual([`file:///app-group/LiveActivity/${name}`]);
      // The native side opens the poster by this name, so it has to be the name written.
      expect(metadata?.posterFileName).toBe(name);
    },
  );
});
