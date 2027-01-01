import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import type { TFunction } from "i18next";
import { PixelRatio } from "react-native";
import { DOWNLOAD_STALL_AFTER_MS } from "@/constants/Downloads";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { fakeFiles } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import { requireOnPlatform, stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";

// The Live Activity only exists on the iPhone and the iPad.
stubReactNative({ OS: "ios", isTV: false });
jest.mock("@/modules/background-downloader", () => ({
  __esModule: true,
  default: {
    // The native side hands back a plain path, not a file:// URI.
    getLiveActivityDirectory: () => "/app-group/LiveActivity",
  },
}));

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

// liveActivity.ts reads Platform when it loads, so it is required after the stub above.
const { buildDownloadActivityMetadata } =
  require("./liveActivity") as typeof import("./liveActivity");

const api = makeApi();
const t = ((key: string) => key) as unknown as TFunction;

const stage = (item: BaseItemDto) =>
  buildDownloadActivityMetadata({ item, api, t });

beforeEach(() => {
  setJellyfinHeaders();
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

  // The native download would take the user's custom headers wherever a redirect leads.
  describe("with the user's custom headers", () => {
    const CUSTOM = { "X-Gateway-Token": "invented" };
    const movie: BaseItemDto = {
      Id: "movie-1",
      Type: "Movie",
      ImageTags: { Primary: "tag-1" },
    };
    let server: MockAdapter;

    beforeEach(() => {
      setJellyfinHeaders(CUSTOM);
      server = new MockAdapter(axios);
    });
    afterEach(() => server.restore());

    test("is asked for with them, by the client that keeps them to their server", async () => {
      server.onGet().reply(200, new Uint8Array([1, 2, 3]).buffer);

      const metadata = await stage(movie);

      expect(fakeFiles.downloads()).toEqual([]);
      expect(server.history.get).toHaveLength(1);
      expect(server.history.get[0].headers).toMatchObject(CUSTOM);
      expect(metadata?.posterFileName).toBe("movie-1.jpg");
      expect(fakeFiles.remaining()).toContain(
        "file:///app-group/LiveActivity/movie-1.jpg",
      );
    });

    test("leaves no file when it is cut halfway", async () => {
      server.onGet().networkError();

      const metadata = await stage(movie);

      expect(metadata?.posterFileName).toBeUndefined();
      expect(fakeFiles.remaining()).toEqual(["file:///app-group/LiveActivity"]);
    });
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

describe("the text native shows of a download", () => {
  const movie: BaseItemDto = {
    Id: "movie-1",
    Type: "Movie",
    Name: "Some Movie",
    ProductionYear: 2019,
    ImageTags: { Primary: "tag-1" },
  };

  // Each platform gets modules of its own, the double of the file system included.
  const on = async (
    platform: Parameters<typeof requireOnPlatform>[0],
    item = movie,
  ) => {
    const { build, files } = requireOnPlatform(platform, () => ({
      build: (require("./liveActivity") as typeof import("./liveActivity"))
        .buildDownloadActivityMetadata,
      files: (
        require("@/test-utils/fileSystem") as typeof import("@/test-utils/fileSystem")
      ).fakeFiles,
    }));
    const metadata = await build({
      item,
      api,
      t,
      estimatedTotalBytes: 1000,
    });
    return { metadata, posters: files.downloads().length };
  };

  // The Android notification had neither a title nor a word: it said "Streamyfin" and a number.
  test.each(["ios", "android"] as const)(
    "says on %s what the download does, or waits for",
    async (OS) => {
      const { metadata } = await on({ OS, isTV: false });

      expect(metadata).toMatchObject({
        itemId: "movie-1",
        title: "Some Movie",
        subtitle: "2019",
        estimatedTotalBytes: 1000,
        // The same silence as on the downloads page.
        stallAfterMs: DOWNLOAD_STALL_AFTER_MS,
        labels: {
          downloading: "home.downloads.live_activity.downloading",
          completed: "home.downloads.live_activity.completed",
          failed: "home.downloads.live_activity.failed",
          queued: "home.downloads.live_activity.queued",
          waiting_server: "home.downloads.live_activity.waiting_server",
          no_space: "home.downloads.live_activity.no_space",
          stalled: "home.downloads.stalled",
          channel: "home.downloads.downloads_title",
        },
      });
    },
  );

  // The one line Android has for it: every episode of a series would read the same without them.
  test.each([
    ["all of it", { ParentIndexNumber: 5 }, "Lost · S05E14 · Pilot"],
    ["no season", {}, "Lost · E14 · Pilot"],
    ["no number", { IndexNumber: undefined }, "Lost · Pilot"],
    ["no series", { SeriesName: null, ParentIndexNumber: 5 }, "S05E14 · Pilot"],
    ["no name", { Name: null, ParentIndexNumber: 5 }, "Lost · S05E14"],
  ])(
    "says which episode on Android, given %s",
    async (_label, given, title) => {
      const item: BaseItemDto = {
        Id: "episode-1",
        Type: "Episode",
        Name: "Pilot",
        SeriesName: "Lost",
        IndexNumber: 14,
        ...given,
      };
      const { metadata } = await on({ OS: "android", isTV: false }, item);
      expect(metadata?.title).toBe(title);
    },
  );

  test("fetches a poster for iOS alone, as the Android notification has none", async () => {
    expect((await on({ OS: "ios", isTV: false })).posters).toBe(1);

    const { metadata, posters } = await on({ OS: "android", isTV: false });
    expect(metadata?.title).toBe("Some Movie");
    expect(metadata?.posterFileName).toBeUndefined();
    expect(posters).toBe(0);
  });

  test("is not made on a TV, which downloads nothing", async () => {
    for (const OS of ["ios", "android"] as const) {
      expect((await on({ OS, isTV: true })).metadata).toBeUndefined();
    }
  });

  test.each([
    "downloading",
    "completed",
    "failed",
    "queued",
    "waiting_server",
    "no_space",
  ])("has a sentence in the app's language for %s", (state) => {
    const { live_activity } = en.home.downloads;
    expect(live_activity[state as keyof typeof live_activity]).toBeTruthy();
  });
});
