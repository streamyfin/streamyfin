import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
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

describe("the poster staged for the download Live Activity", () => {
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
        url: `https://jellyfin.example.com/Items/${id}/Images/Primary?fillWidth=300&quality=90&tag=tag-1`,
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

describe("the subtitle of the download Live Activity", () => {
  const episode: BaseItemDto = {
    Id: "episode-1",
    Type: "Episode",
    Name: "Pilot",
    SeriesName: "Lost",
  };

  // An episode of a "Season Unknown" read "S??E1100", and a special "S??E01".
  test.each([
    ["both numbers", 1, 5, "S01E05 · Pilot"],
    ["no season", undefined, 1100, "E1100 · Pilot"],
    ["a null season", null, 1100, "E1100 · Pilot"],
    ["a special", 0, 1, "S00E01 · Pilot"],
    ["an episode 0", 1, 0, "S01E00 · Pilot"],
    ["no number", 1, undefined, "Pilot"],
    ["a null number", 1, null, "Pilot"],
  ])(
    "names an episode with %s",
    async (_label, ParentIndexNumber, IndexNumber, subtitle) => {
      const metadata = await stage({
        ...episode,
        ParentIndexNumber,
        IndexNumber,
      });

      expect(metadata).toMatchObject({ title: "Lost", subtitle });
    },
  );

  test("is the code alone when the episode has no name", async () => {
    const metadata = await stage({
      ...episode,
      Name: undefined,
      IndexNumber: 1100,
    });

    expect(metadata?.subtitle).toBe("E1100");
  });
});
