import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { stubReactNative } from "@/test-utils/reactNative";

// --- Module-boundary stubs: keep the native surface out of this spec ---
stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);
jest.mock("@/components/BitrateSelector", () => ({}));
// No proxy headers in these specs.
beforeEach(() => setJellyfinHeaders());
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
}));

// Fake expo-file-system that records download calls instead of hitting disk.
type RecordedDownload = {
  url: string;
  destination: string;
  options?: { headers?: Record<string, string> };
};
const downloads: RecordedDownload[] = [];
let inFlight = 0;
let maxInFlight = 0;
/** Paths the file system throws on, whatever is asked of them. */
const broken = new Set<string>();
/** Paths whose next download is cut halfway, which on Android leaves what came under that name. */
const cut = new Set<string>();
const onDisk = new Set<string>();

class mockFakeDirectory {
  uri: string;
  get exists() {
    return !broken.has(this.uri);
  }
  constructor(...parts: (string | mockFakeDirectory)[]) {
    this.uri = `${parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/")}/`;
  }
  create() {
    if (broken.has(this.uri)) throw new Error("EACCES");
  }
}
class mockFakeFile {
  uri: string;
  get exists() {
    if (broken.has(this.uri)) throw new Error("EIO");
    return onDisk.has(this.uri);
  }
  delete() {
    onDisk.delete(this.uri);
  }
  async write() {
    onDisk.add(this.uri);
    if (cut.delete(this.uri)) throw new Error("ENOSPC");
  }
  move(destination: mockFakeFile) {
    onDisk.delete(this.uri);
    onDisk.add(destination.uri);
  }
  size = 0;
  constructor(...parts: (string | mockFakeDirectory | mockFakeFile)[]) {
    this.uri = parts
      .map((p) => (typeof p === "string" ? p : p.uri.replace(/\/$/, "")))
      .join("/");
  }
  static downloadFileAsync = async (
    url: string,
    destination: mockFakeFile,
    options?: { headers?: Record<string, string> },
  ) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight--;
    if (cut.delete(destination.uri)) {
      onDisk.add(destination.uri);
      throw new Error("unexpected end of stream");
    }
    // As native does, once the server has answered.
    if (onDisk.has(destination.uri)) {
      throw new Error("Destination already exists");
    }
    onDisk.add(destination.uri);
    downloads.push({ url, destination: destination.uri, options });
    return destination;
  };
}
// jest.mock is hoisted above the class declarations, so the classes are read
// through getters: by the time the module under test touches them, their
// temporal dead zone is over.
jest.mock("expo-file-system", () => ({
  get Directory() {
    return mockFakeDirectory;
  },
  get File() {
    return mockFakeFile;
  },
  Paths: { document: "file:///documents" },
}));

import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { store } from "@/utils/store";
import {
  downloadAdditionalAssets,
  downloadSubtitles,
  downloadTrickplayImages,
} from "./additionalDownloads";

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

const api = makeApi();
// makeApi() throws on unmatched requests; the segment fetch is not under test.
api.mock.onGet(/\/MediaSegments\//).reply(200, { Items: [] });

const trickplayItem: BaseItemDto = {
  Id: "item-1",
  Name: "Some Movie",
  Type: "Movie",
  RunTimeTicks: 3_600 * JELLYFIN_TICKS_PER_SECOND, // 1 hour → 4 sheets at 10s interval, 100 tiles
  Trickplay: {
    "item-1": {
      "320": {
        Interval: 10_000,
        TileWidth: 10,
        TileHeight: 10,
        Width: 320,
        Height: 180,
      },
    },
  },
};

const VIDEO = "item-1.source-1.mp4";

beforeEach(() => {
  downloads.length = 0;
  inFlight = 0;
  maxInFlight = 0;
  broken.clear();
  cut.clear();
  onDisk.clear();
  store.set(apiAtom, api);
});

describe("downloadTrickplayImages", () => {
  test("downloads every sheet from the authenticated sheet URL", async () => {
    await downloadTrickplayImages(trickplayItem, api, VIDEO);

    expect(downloads).toEqual(
      [0, 1, 2, 3].map((index) => ({
        url: `https://jellyfin.example.com/Videos/item-1/Trickplay/320/${index}.jpg?ApiKey=SECRET_TOKEN`,
        destination: `file:///documents/item-1.source-1_trickplay/${index}.jpg`,
        options: {},
      })),
    );
  });

  test("builds sheet URLs from the passed api, not the global store", async () => {
    store.set(apiAtom, null);

    await downloadTrickplayImages(trickplayItem, api, VIDEO);

    expect(downloads.map((download) => download.url)).toEqual([
      "https://jellyfin.example.com/Videos/item-1/Trickplay/320/0.jpg?ApiKey=SECRET_TOKEN",
      "https://jellyfin.example.com/Videos/item-1/Trickplay/320/1.jpg?ApiKey=SECRET_TOKEN",
      "https://jellyfin.example.com/Videos/item-1/Trickplay/320/2.jpg?ApiKey=SECRET_TOKEN",
      "https://jellyfin.example.com/Videos/item-1/Trickplay/320/3.jpg?ApiKey=SECRET_TOKEN",
    ]);
  });
});

describe("downloadSubtitles", () => {
  test("downloads external subtitles with the Authorization header and rewrites DeliveryUrl to the local file", async () => {
    const mediaSource: MediaSourceInfo = {
      MediaStreams: [
        {
          Type: "Subtitle",
          DeliveryMethod: "External",
          DeliveryUrl: "/Videos/item-1/subs/3/Stream.srt",
          Index: 3,
          Codec: "srt",
        },
      ],
    };

    const result = await downloadSubtitles(mediaSource, VIDEO, api);

    expect(downloads).toEqual([
      {
        url: "https://jellyfin.example.com/Videos/item-1/subs/3/Stream.srt",
        destination: "file:///documents/item-1.source-1_subtitle_3.srt",
        options: {
          headers: {
            Authorization:
              'MediaBrowser DeviceId="device-1", Token="SECRET_TOKEN"',
          },
        },
      },
    ]);
    expect(result.MediaStreams?.[0].DeliveryUrl).toBe(
      "file:///documents/item-1.source-1_subtitle_3.srt",
    );
  });

  test("downloads an IsExternalUrl subtitle from its absolute url with no Jellyfin credentials", async () => {
    const mediaSource: MediaSourceInfo = {
      MediaStreams: [
        {
          Type: "Subtitle",
          DeliveryMethod: "External",
          DeliveryUrl: "https://subs.example.org/opensubtitles/9/Stream.srt",
          IsExternalUrl: true,
          Index: 9,
          Codec: "srt",
        },
      ],
    };

    await downloadSubtitles(mediaSource, VIDEO, api);

    expect(downloads).toEqual([
      {
        url: "https://subs.example.org/opensubtitles/9/Stream.srt",
        destination: "file:///documents/item-1.source-1_subtitle_9.srt",
        options: {},
      },
    ]);
  });

  test("downloads subtitles one at a time (concurrent extraction corrupts Jellyfin's output)", async () => {
    const mediaSource: MediaSourceInfo = {
      MediaStreams: [0, 1, 2].map((index) => ({
        Type: "Subtitle",
        DeliveryMethod: "External",
        DeliveryUrl: `/Videos/item-1/subs/${index}/Stream.srt`,
        Index: index,
        Codec: "srt",
      })),
    };

    await downloadSubtitles(mediaSource, VIDEO, api);

    expect(downloads.length).toBe(3);
    expect(maxInFlight).toBe(1);
  });

  // The server can take a minute to extract one: time to cancel the title and ask for it again.
  // The first one may still be writing the file when the second is told that it is there.
  test("leaves the file of another start of the title alone, and does not take it for a whole one", async () => {
    const start = () =>
      downloadSubtitles(
        {
          MediaStreams: [
            {
              Type: "Subtitle",
              DeliveryMethod: "External",
              DeliveryUrl: "/Videos/item-1/subs/3/Stream.srt",
              Index: 3,
              Codec: "srt",
            },
          ],
        },
        VIDEO,
        api,
      );
    const file = "file:///documents/item-1.source-1_subtitle_3.srt";

    const results = await Promise.all([start(), start()]);

    expect([...onDisk]).toEqual([file]);
    expect(
      results.map(({ MediaStreams }) => MediaStreams?.[0].DeliveryUrl),
    ).toEqual([file, "/Videos/item-1/subs/3/Stream.srt"]);
  });
});

// The native download takes its headers wherever a redirect leads, so the user's own never go in it.
describe("with the user's custom headers", () => {
  const CUSTOM = { "X-Gateway-Token": "invented" };
  const FOLDER = "file:///documents/item-1.source-1_trickplay";
  const SUBTITLE = "file:///documents/item-1.source-1_subtitle_3.srt";
  const subtitles = (stream = {}): MediaSourceInfo => ({
    MediaStreams: [
      {
        Type: "Subtitle",
        DeliveryMethod: "External",
        DeliveryUrl: "/Videos/item-1/subs/3/Stream.srt",
        Index: 3,
        Codec: "srt",
        ...stream,
      },
    ],
  });
  let server: MockAdapter;

  beforeEach(() => {
    setJellyfinHeaders(CUSTOM);
    server = new MockAdapter(axios);
    server.onGet().reply(200, new Uint8Array([1, 2, 3]).buffer);
  });
  afterEach(() => server.restore());

  test("a sheet is asked for with them, by the client that keeps them to their server", async () => {
    await downloadTrickplayImages(trickplayItem, api, VIDEO);

    expect(downloads).toEqual([]);
    expect(server.history.get).toHaveLength(4);
    for (const { headers } of server.history.get) {
      expect(headers).toMatchObject(CUSTOM);
    }
    expect([...onDisk].sort()).toEqual(
      [0, 1, 2, 3].map((index) => `${FOLDER}/${index}.jpg`),
    );
  });

  test("a subtitle is too, with the session's", async () => {
    await downloadSubtitles(subtitles(), VIDEO, api);

    expect(downloads).toEqual([]);
    expect(server.history.get).toHaveLength(1);
    expect(server.history.get[0].headers).toMatchObject({
      ...CUSTOM,
      Authorization: 'MediaBrowser DeviceId="device-1", Token="SECRET_TOKEN"',
    });
  });

  test("a subtitle on another server gets neither", async () => {
    await downloadSubtitles(
      subtitles({
        DeliveryUrl: "https://subs.example.org/9/Stream.srt",
        IsExternalUrl: true,
      }),
      VIDEO,
      api,
    );

    expect(server.history.get).toHaveLength(0);
    expect(downloads.map(({ options }) => options)).toEqual([{}]);
  });

  test("a file cut halfway leaves nothing, and is fetched again the next time", async () => {
    cut.add(`${FOLDER}/1.jpg.part`).add(`${SUBTITLE}.part`);
    await downloadTrickplayImages(trickplayItem, api, VIDEO);
    const first = await downloadSubtitles(subtitles(), VIDEO, api);

    expect([...onDisk].sort()).toEqual(
      [0, 2, 3].map((index) => `${FOLDER}/${index}.jpg`),
    );
    expect(first.MediaStreams?.[0].DeliveryUrl).toBe(
      "/Videos/item-1/subs/3/Stream.srt",
    );

    await downloadTrickplayImages(trickplayItem, api, VIDEO);
    await downloadSubtitles(subtitles(), VIDEO, api);

    expect(onDisk).toContain(`${FOLDER}/1.jpg`);
    expect(onDisk).toContain(SUBTITLE);
  });

  test("a failure leaves the file another start of the title got meanwhile", async () => {
    server.reset();
    server.onGet().reply(() => {
      onDisk.add(SUBTITLE);
      return [502];
    });

    await downloadSubtitles(subtitles(), VIDEO, api);

    expect([...onDisk]).toEqual([SUBTITLE]);
  });
});

// The subtitle codec ends up in the name of what a download writes, and it is the server's to
// choose. A separator or a parent-directory segment in it used to steer the write out of
// Documents or onto another file. utils.test.ts covers the ids in the video's name.
describe("names built from values the server chooses", () => {
  test.each([
    ["a path separator", "srt/../x", "item-1.source-1_subtitle_3.srt____x"],
    ["a parent-directory segment", "..", "item-1.source-1_subtitle_3.__"],
  ])(
    "writes a subtitle whose Codec is %s to a plain file in Documents",
    async (_label, codec, name) => {
      const mediaSource: MediaSourceInfo = {
        MediaStreams: [
          {
            Type: "Subtitle",
            DeliveryMethod: "External",
            DeliveryUrl: "/Videos/item-1/subs/3/Stream.srt",
            Index: 3,
            Codec: codec,
          },
        ],
      };

      const result = await downloadSubtitles(mediaSource, VIDEO, api);

      expect(downloads.map((download) => download.destination)).toEqual([
        `file:///documents/${name}`,
      ]);
      expect(result.MediaStreams?.[0].DeliveryUrl).toBe(
        `file:///documents/${name}`,
      );
    },
  );
});

describe("downloadAdditionalAssets", () => {
  test("downloads external subtitles for a transcoded media source", async () => {
    const mediaSource: MediaSourceInfo = {
      TranscodingUrl: "/videos/item-2/stream.ts?PlaySessionId=session-1",
      MediaStreams: [
        {
          Type: "Subtitle",
          DeliveryMethod: "External",
          DeliveryUrl: "/Videos/item-2/subs/2/Stream.srt",
          Index: 2,
          Codec: "srt",
        },
      ],
    };
    const item: BaseItemDto = { Id: "item-2", Name: "Some Movie" };

    const result = await downloadAdditionalAssets({
      item,
      mediaSource,
      videoFileName: "item-2.source-1.mp4",
      api,
      saveImageFn: async () => {},
      saveSeriesImageFn: async () => {},
    });

    expect(downloads).toEqual([
      {
        url: "https://jellyfin.example.com/Videos/item-2/subs/2/Stream.srt",
        destination: "file:///documents/item-2.source-1_subtitle_2.srt",
        options: {
          headers: {
            Authorization:
              'MediaBrowser DeviceId="device-1", Token="SECRET_TOKEN"',
          },
        },
      },
    ]);
    expect(result.updatedMediaSource.MediaStreams?.[0].DeliveryUrl).toBe(
      "file:///documents/item-2.source-1_subtitle_2.srt",
    );
  });

  test("downloads the trickplay sheets of the version being downloaded", async () => {
    // Trickplay is keyed by media source ID: an alternate version's sheets
    // are its own, and the offline player reads that version's entry.
    const item: BaseItemDto = {
      ...trickplayItem,
      Trickplay: {
        ...trickplayItem.Trickplay,
        alt: { "480": { ...trickplayItem.Trickplay?.["item-1"]?.["320"] } },
      },
    };

    await downloadAdditionalAssets({
      item,
      mediaSource: { Id: "alt" },
      videoFileName: "item-1.alt.mp4",
      api,
      saveImageFn: async () => {},
      saveSeriesImageFn: async () => {},
    });

    expect(downloads.map((download) => download.url)).toContain(
      "https://jellyfin.example.com/Videos/item-1/Trickplay/480/0.jpg?ApiKey=SECRET_TOKEN&MediaSourceId=alt",
    );
    expect(
      downloads.some((download) => download.url.includes("/Trickplay/320/")),
    ).toBe(false);
    expect(downloads[0].destination).toBe(
      "file:///documents/item-1.alt_trickplay/0.jpg",
    );
  });

  // Sentry's "Failed to start download" on a full disk: the folder of the trickplay sheets could
  // not be created, and the film never started for it.
  describe("when a file next to the video fails", () => {
    const subtitle = (index: number) => ({
      Type: "Subtitle" as const,
      DeliveryMethod: "External" as const,
      DeliveryUrl: `/Videos/item-1/subs/${index}/Stream.srt`,
      Index: index,
      Codec: "srt",
    });
    const fetchAssets = () =>
      downloadAdditionalAssets({
        item: trickplayItem,
        mediaSource: { MediaStreams: [subtitle(2), subtitle(3)] },
        videoFileName: VIDEO,
        api,
        saveImageFn: async () => {},
        saveSeriesImageFn: async () => {},
      });
    const FOLDER = "file:///documents/item-1.source-1_trickplay/";

    test("goes without the trickplay whose folder cannot be created", async () => {
      broken.add(FOLDER);

      const result = await fetchAssets();

      expect(result.trickPlayData).toBeUndefined();
      expect(downloads.map(({ destination }) => destination)).toEqual([
        "file:///documents/item-1.source-1_subtitle_2.srt",
        "file:///documents/item-1.source-1_subtitle_3.srt",
      ]);
    });

    test("keeps the other sheets when one cannot be written", async () => {
      broken.add(`${FOLDER}1.jpg`);

      const result = await fetchAssets();

      expect(result.trickPlayData?.path).toBe(FOLDER);
      expect(
        downloads
          .map(({ destination }) => destination)
          .filter((destination) => destination.startsWith(FOLDER)),
      ).toEqual([`${FOLDER}0.jpg`, `${FOLDER}2.jpg`, `${FOLDER}3.jpg`]);
    });

    test("keeps the other subtitles when one cannot be written", async () => {
      broken.add("file:///documents/item-1.source-1_subtitle_2.srt");

      const { updatedMediaSource } = await fetchAssets();

      expect(
        updatedMediaSource.MediaStreams?.map(({ DeliveryUrl }) => DeliveryUrl),
      ).toEqual([
        "/Videos/item-1/subs/2/Stream.srt",
        "file:///documents/item-1.source-1_subtitle_3.srt",
      ]);
    });

    // Asked for again, a failed title keeps the files next to it that are there.
    test.each([
      ["subtitle", "file:///documents/item-1.source-1_subtitle_2.srt"],
      ["sheet", `${FOLDER}1.jpg`],
    ])("fetches a %s cut halfway again the next time", async (_file, uri) => {
      cut.add(uri);
      await fetchAssets();
      expect(onDisk).not.toContain(uri);
      downloads.length = 0;

      await fetchAssets();

      expect(downloads.map(({ destination }) => destination)).toContain(uri);
    });
  });
});
