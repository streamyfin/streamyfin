import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import i18next from "i18next";
import { Platform } from "react-native";
import { MAX_ON_SCREEN_PEOPLE } from "@/constants/Playback";
import type { NativePlayerStrings } from "@/modules/mpv-player";
import { setJellyfinHeaders } from "@/test-utils/customHeaders";
import { CACHE, fakeFiles } from "@/test-utils/fileSystem";
import en from "@/translations/en.json";
import type { Settings } from "@/utils/atoms/settings";
import { getStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import {
  buildMetadata,
  buildNativePlayerConfig,
  buildNativePlayerStrings,
  buildOnScreenPeople,
} from "./buildNativePlayerConfig";

jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getStreamUrl: jest.fn(),
}));
// The settings module drags the settings UI in behind it, and none of it has
// a say in the headers.
jest.mock("@/utils/atoms/settings", () => ({
  getActivePlayerType: jest.fn(() => "mpv"),
  // The gestures fall back to the real defaults for an unset switch.
  defaultValues: jest.requireActual("@/utils/atoms/settings").defaultValues,
}));
// The sidecar cache, faked so the external-subtitle pass can be exercised
// hermetically (same double as externalSubtitles.test.ts).
jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: (...args: unknown[]) => mockDetectBitrate(...args),
}));
jest.mock("@/utils/profiles/native", () => ({
  generateDeviceProfile: () => ({}),
}));
let mockCastAvailable = true;
jest.mock("@/modules/mpv-player/src/cast", () => ({
  isCastAvailable: () => mockCastAvailable,
}));

const mockDetectBitrate = jest.fn(async (..._args: unknown[]) => 12_000_000);

const SERVER = "https://jellyfin.example";
const api = { basePath: SERVER, accessToken: "token" } as Api;
const item: BaseItemDto = { Id: "item-1", Name: "Movie", Type: "Movie" };

const { File } = jest.requireActual("@/test-utils/fileSystem")
  .fileSystemModule as typeof import("@/test-utils/fileSystem")["fileSystemModule"];
const { localSubtitleFileName } =
  require("./externalSubtitles") as typeof import("./externalSubtitles");
const getActivePlayerType = jest.requireMock("@/utils/atoms/settings")
  .getActivePlayerType as jest.Mock;

/** The stream headers the native player is handed for one negotiated stream. */
const streamHeaders = async (stream: {
  url: string;
  requiredHttpHeaders?: Record<string, string>;
  remote?: boolean;
  transcodingUrl?: string;
}) => {
  jest.mocked(getStreamUrl).mockResolvedValue({
    url: stream.url,
    sessionId: "session-1",
    mediaSource: {
      Id: "source-1",
      MediaStreams: [],
      ...(stream.remote ? { IsRemote: true, Protocol: "Http" } : {}),
      TranscodingUrl: stream.transcodingUrl,
    },
    requiredHttpHeaders: stream.requiredHttpHeaders,
  } as Awaited<ReturnType<typeof getStreamUrl>>);

  const built = await buildNativePlayerConfig({
    api,
    userId: "user-1",
    settings: {
      playbackSpeedPerShow: {},
      playbackSpeedPerMedia: {},
    } as Settings,
    req: { itemId: "item-1", offline: false },
    getDownloadedItemById: () => undefined,
    strings: {} as NativePlayerStrings,
    originalLabel: "Original",
    burnedInLabel: (subtitle: string) => subtitle,
    trackTags: { forced: "Forced", default: "Default", external: "External" },
    qualityLabel: (bitrate: { key: string }) =>
      bitrate.key === "Auto" ? "Auto" : bitrate.key,
    item,
  });
  return built?.config.stream.headers;
};

beforeAll(() => i18next.init({ lng: "sv", resources: {} }));
beforeEach(() => i18next.changeLanguage("sv"));
afterEach(() => setJellyfinHeaders());

describe("the native player's stream headers", () => {
  test("ask the server for the app language", async () => {
    // A Jellyfin 12 server localizes what it answers from this header.
    expect(
      await streamHeaders({ url: `${SERVER}/Videos/1/stream.mkv` }),
    ).toEqual({
      "Accept-Language": "sv",
      Authorization: 'MediaBrowser Token=""',
    });
  });

  // The stream's address holds the key, so the token stays out of the headers.
  // Authorization itself has to be there: Cloudflare caches an .mp4 piece, its
  // 404 included, unless the request carries one.
  test.each([
    ["the file itself", undefined],
    ["a transcode", "/videos/1/master.m3u8?ApiKey=token"],
  ])(
    "carry an Authorization with no token in it for %s",
    async (_, transcodingUrl) => {
      setJellyfinHeaders({ "X-Proxy": "secret" }, SERVER);

      expect(
        await streamHeaders({
          url: `${SERVER}${transcodingUrl ?? "/Videos/1/stream?ApiKey=token"}`,
          transcodingUrl,
        }),
      ).toEqual({
        "Accept-Language": "sv",
        Authorization: 'MediaBrowser Token=""',
        "X-Proxy": "secret",
      });
    },
  );

  test("never carry a comma", async () => {
    // mpv takes the headers as one comma separated list with no escape, so a
    // weighted language list would split into broken header lines.
    await i18next.changeLanguage("sv,en;q=0.8");

    const headers = await streamHeaders({
      url: `${SERVER}/Videos/1/stream.mkv`,
    });

    expect(Object.values(headers ?? {}).join("")).not.toContain(",");
  });

  test("keep a custom header of the same name instead", async () => {
    setJellyfinHeaders({ "accept-language": "de" }, SERVER);

    expect(
      await streamHeaders({ url: `${SERVER}/Videos/1/stream.mkv` }),
    ).toEqual({
      "accept-language": "de",
      Authorization: 'MediaBrowser Token=""',
    });
  });

  // The file is local, its segments still come from the server.
  test("go with a local resume playlist too", async () => {
    setJellyfinHeaders({ "X-Proxy": "secret" }, SERVER);

    expect(
      await streamHeaders({
        url: "file:///cache/resume-playlist/session-1/master.m3u8",
      }),
    ).toEqual({
      "X-Proxy": "secret",
      "Accept-Language": "sv",
      Authorization: 'MediaBrowser Token=""',
    });
  });

  // An M3U tuner asks for a browser User-Agent. The server fetches the tuner
  // with it; sent to the server, it reads as a browser to a proxy in front.
  test("leave out what the source requires when the server serves the stream", async () => {
    expect(
      await streamHeaders({
        url: `${SERVER}/Videos/1/stream.mkv`,
        requiredHttpHeaders: { "User-Agent": "Mozilla/5.0" },
      }),
    ).not.toHaveProperty("User-Agent");
  });

  test("carry what the source requires to a remote stream", async () => {
    expect(
      await streamHeaders({
        url: "https://cdn.example/live.m3u8",
        requiredHttpHeaders: { "User-Agent": "Mozilla/5.0" },
        remote: true,
      }),
    ).toEqual({ "User-Agent": "Mozilla/5.0" });
  });

  test("leave out what a remote source requires when the server transcodes it", async () => {
    expect(
      await streamHeaders({
        url: `${SERVER}/videos/1/master.m3u8`,
        requiredHttpHeaders: { "User-Agent": "Mozilla/5.0" },
        remote: true,
        transcodingUrl: "/videos/1/master.m3u8",
      }),
    ).not.toHaveProperty("User-Agent");
  });

  // MpvStreamAccess.kt tells the server's streams from a channel's own by it.
  test("carry the Authorization on a remote source the server transcodes", async () => {
    setJellyfinHeaders({ "X-Proxy": "secret" }, SERVER);

    expect(
      await streamHeaders({
        url: `${SERVER}/videos/1/master.m3u8`,
        remote: true,
        transcodingUrl: "/videos/1/master.m3u8",
      }),
    ).toEqual({
      "Accept-Language": "sv",
      Authorization: 'MediaBrowser Token=""',
      "X-Proxy": "secret",
    });
  });

  // The playlist is a file on the device: the address to judge is the server's.
  test("carry the Authorization on a remote source resumed through a local playlist", async () => {
    setJellyfinHeaders({ "X-Proxy": "secret" }, SERVER);

    expect(
      await streamHeaders({
        url: "file:///cache/resume-playlist/session-1/master.m3u8",
        remote: true,
        transcodingUrl: "/videos/1/master.m3u8",
      }),
    ).toEqual({
      "Accept-Language": "sv",
      Authorization: 'MediaBrowser Token=""',
      "X-Proxy": "secret",
    });
  });

  test("leave the Authorization out of a remote source played from its own host", async () => {
    setJellyfinHeaders({ "X-Proxy": "secret" }, SERVER);

    expect(
      await streamHeaders({
        url: "https://cdn.example/film.mp4",
        remote: true,
      }),
    ).toBeUndefined();
  });

  // A header of that name takes the place of the login.
  test("leave the Authorization out of a remote source whose address holds a login", async () => {
    expect(
      await streamHeaders({
        url: `${SERVER.replace("://", "://user:pass@")}/iptv/1.ts`,
        remote: true,
      }),
    ).toEqual({ "Accept-Language": "sv" });
  });

  test("leave the Authorization out of a remote source that requires headers", async () => {
    expect(
      await streamHeaders({
        url: `${SERVER}/iptv/1.m3u8`,
        requiredHttpHeaders: { Referer: "https://channel.example/" },
        remote: true,
      }),
    ).toEqual({
      "Accept-Language": "sv",
      Referer: "https://channel.example/",
    });
  });

  test("say nothing about the language to a remote stream", async () => {
    // The player sends its headers to whoever hosts the stream.
    expect(
      await streamHeaders({
        url: "https://cdn.example/live.m3u8",
        remote: true,
      }),
    ).toBeUndefined();
  });
});

// The "Video output" setting is Android's and only shown there. A value that
// roamed in with the settings must not reach iOS, whose player has one output.
describe("the native player's video output driver", () => {
  test("is not sent on iOS", async () => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    const built = await buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
        mpvVoDriver: "gpu",
      } as Settings,
      req: { itemId: "item-1", offline: false },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item,
    });

    expect(built?.config.engine).toBe("mpv");
    expect(built?.config.voDriver).toBeUndefined();
  });
});

// Android may clear the local playlist from its cache while the film is paused.
test("the server's address goes with a local resume playlist, and the play that may be left with the request", async () => {
  const local = "file:///cache/resume-playlist/session-1/master.m3u8";
  const serverUrl = `${SERVER}/videos/1/master.m3u8`;
  jest.mocked(getStreamUrl).mockResolvedValue({
    url: local,
    serverUrl,
    sessionId: "session-1",
    mediaSource: { Id: "source-1", MediaStreams: [] },
  } as Awaited<ReturnType<typeof getStreamUrl>>);
  const { signal } = new AbortController();

  const built = await buildNativePlayerConfig({
    api,
    userId: "user-1",
    settings: {
      playbackSpeedPerShow: {},
      playbackSpeedPerMedia: {},
    } as Settings,
    req: { itemId: "item-1", offline: false },
    getDownloadedItemById: () => undefined,
    strings: {} as NativePlayerStrings,
    originalLabel: "Original",
    burnedInLabel: (subtitle: string) => subtitle,
    trackTags: { forced: "Forced", default: "Default", external: "External" },
    qualityLabel: (bitrate: { key: string }) => bitrate.key,
    item,
    signal,
  });

  expect(built?.config.stream).toMatchObject({ url: local, serverUrl });
  expect(jest.mocked(getStreamUrl).mock.calls.at(-1)?.[0].signal).toBe(signal);
});

describe("the native player's item length", () => {
  const metadataFor = async (
    runTimeTicks: number | undefined,
    versionRunTimeTicks?: number,
  ) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: {
        Id: "source-1",
        MediaStreams: [],
        RunTimeTicks: versionRunTimeTicks,
      },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    const built = await buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
      } as Settings,
      req: { itemId: "item-1", offline: false },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item: { ...item, RunTimeTicks: runTimeTicks },
    });
    // Returned as undefined, it would pass for a length left out.
    const metadata = built?.config.metadata;
    if (!metadata) throw new Error("The config has no metadata");
    return metadata;
  };

  test("is the server's, for the scrubber while the stream opens", async () => {
    expect((await metadataFor(72_000_000_000)).durationSec).toBe(7200);
  });

  // The item's own length is its primary version's.
  test("is the one of the version played", async () => {
    const metadata = await metadataFor(72_000_000_000, 94_800_000_000);
    expect(metadata.durationSec).toBe(9480);
  });

  test("is left out when the server does not know it", async () => {
    expect((await metadataFor(undefined)).durationSec).toBeUndefined();
  });
});

describe("the native player's exit confirmation", () => {
  const confirmExit = async (confirmBeforeStoppingPlayback: boolean) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    const built = await buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
        confirmBeforeStoppingPlayback,
      } as Settings,
      req: { itemId: "item-1", offline: false },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item,
    });
    return built?.config.ui?.confirmExitEnabled;
  };

  test("is asked for while the setting is on", async () => {
    expect(await confirmExit(true)).toBe(true);
  });

  test("is skipped once the setting is off", async () => {
    expect(await confirmExit(false)).toBe(false);
  });
});

describe("the native player's quality", () => {
  const AUTO = { key: "Auto", value: undefined };

  const CHANNEL: BaseItemDto = {
    Id: "item-1",
    Name: "Channel",
    Type: "TvChannel",
  };

  const build = async (
    bitrateValue?: number | "auto" | "max",
    defaultBitrate: Settings["defaultBitrate"] = AUTO,
    played: BaseItemDto = item,
    maxStreamingBitrate?: { value: number | undefined },
    linkInUse?: boolean,
    neverTranscodeAtMax = false,
  ) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    return buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
        defaultBitrate,
        neverTranscodeAtMax,
      } as Settings,
      req: { itemId: "item-1", offline: false, bitrateValue },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Automatique" : bitrate.key,
      item: played,
      maxStreamingBitrate,
      linkInUse,
    });
  };

  const askedBitrate = () =>
    jest.mocked(getStreamUrl).mock.calls.at(-1)?.[0].maxStreamingBitrate;

  beforeEach(() => {
    jest.mocked(getStreamUrl).mockClear();
    mockDetectBitrate.mockClear();
  });

  // A Play command from another client names no quality: Live TV played at
  // the default there, measured or capped, and uncapped everywhere else.
  test("plays live television that names no quality uncapped, without measuring", async () => {
    await build(undefined, AUTO, CHANNEL);

    expect(mockDetectBitrate).not.toHaveBeenCalled();
    expect(askedBitrate()).toBeUndefined();
  });

  test("plays live television that names no quality uncapped under a fixed default", async () => {
    await build(undefined, { key: "4 Mbps", value: 4_000_000 }, CHANNEL);

    expect(askedBitrate()).toBeUndefined();
  });

  test("plays live television at a bitrate picked by hand", async () => {
    await build(8_000_000, AUTO, CHANNEL);

    expect(askedBitrate()).toBe(8_000_000);
  });

  test("asks the server for what Auto measures", async () => {
    await build("auto");

    expect(mockDetectBitrate).toHaveBeenCalledWith(
      api,
      false,
      expect.objectContaining({ ratio: 0.7 }),
      { linkInUse: false },
    );
    expect(askedBitrate()).toBe(12_000_000);
  });

  // A swap: the stream it replaces still downloads over the link.
  test("measures Auto as the link in use when a stream plays over it", async () => {
    await build("auto", AUTO, item, undefined, true);

    expect(mockDetectBitrate).toHaveBeenCalledWith(
      api,
      false,
      expect.objectContaining({ ratio: 0.7 }),
      { linkInUse: true },
    );
  });

  // A track change re-negotiates the same item: measured again an hour on,
  // Auto measured the old stream's leftovers and could turn a direct play
  // into a transcode.
  test("re-negotiates at the cap it is handed, without measuring", async () => {
    await build("auto", AUTO, item, { value: 9_000_000 });

    expect(mockDetectBitrate).not.toHaveBeenCalled();
    expect(askedBitrate()).toBe(9_000_000);
  });

  test("keeps the cap Auto measured with the session", async () => {
    const built = await build("auto");

    expect(built?.seed.maxStreamingBitrate).toBe(12_000_000);
  });

  // Carried to the next episode and to every re-negotiation, where the
  // detection is reused or, an hour on, run again.
  test("stays Auto for the rest of the session", async () => {
    const built = await build("auto");

    expect(built?.seed.bitrateValue).toBe("auto");
  });

  test("lists Auto in its menu, picked, under its own entry", async () => {
    const built = await build("auto");

    expect(built?.config.tracks?.quality).toEqual([
      expect.objectContaining({
        label: "Automatique",
        jellyfinIndex: -2,
        selected: true,
      }),
      expect.objectContaining({
        label: "Max",
        jellyfinIndex: -1,
        selected: false,
      }),
      expect.objectContaining({
        label: "120 Mbps",
        jellyfinIndex: 120_000_000,
        selected: false,
      }),
      expect.objectContaining({ label: "80 Mbps", selected: false }),
      expect.objectContaining({ label: "60 Mbps", selected: false }),
      expect.objectContaining({ label: "40 Mbps", selected: false }),
      expect.objectContaining({ label: "20 Mbps", selected: false }),
      expect.objectContaining({ label: "15 Mbps", selected: false }),
      expect.objectContaining({ label: "10 Mbps", selected: false }),
      expect.objectContaining({ label: "8 Mbps", selected: false }),
      expect.objectContaining({ label: "6 Mbps", selected: false }),
      expect.objectContaining({ label: "4 Mbps", selected: false }),
      expect.objectContaining({ label: "3 Mbps", selected: false }),
      expect.objectContaining({ label: "1.5 Mbps", selected: false }),
      expect.objectContaining({ label: "720 kbps", selected: false }),
      expect.objectContaining({ label: "420 kbps", selected: false }),
    ]);
  });

  test("asks for no cap under Max, without measuring", async () => {
    const built = await build("max");

    expect(mockDetectBitrate).not.toHaveBeenCalled();
    expect(askedBitrate()).toBeUndefined();
    expect(built?.config.tracks?.quality?.[1]).toEqual(
      expect.objectContaining({ label: "Max", selected: true }),
    );
  });

  // The default quality stands in for a request that names none: a SyncPlay
  // group, a Play command from another client.
  test.each([
    ["Max", "max", AUTO, item, true],
    ["a default of Max", undefined, { key: "Max" }, item, true],
    ["Auto", "auto", AUTO, item, false],
    ["a fixed quality", 8_000_000, AUTO, item, false],
    ["a channel", undefined, AUTO, CHANNEL, false],
    ["a channel at Max by hand", "max", AUTO, CHANNEL, false],
  ] as const)(
    "never transcoding at Max, %s",
    async (_, request, defaultBitrate, played, forced) => {
      const seed = async (neverTranscodeAtMax: boolean) => {
        const built = await build(
          request,
          defaultBitrate as Settings["defaultBitrate"],
          played,
          undefined,
          undefined,
          neverTranscodeAtMax,
        );
        const asked = jest.mocked(getStreamUrl).mock.calls.at(-1)?.[0];
        // What the session keeps is what the stream was asked for.
        expect(built?.seed.forceOriginal).toBe(asked?.forceOriginal);
        return built?.seed.forceOriginal;
      };

      expect(await seed(true)).toBe(forced);
      expect(await seed(false)).toBe(false);
    },
  );

  test("asks for a fixed quality as it is", async () => {
    await build(8_000_000);

    expect(mockDetectBitrate).not.toHaveBeenCalled();
    expect(askedBitrate()).toBe(8_000_000);
  });

  // Auto then behaves as Max does.
  test("asks for no cap when Auto measures nothing", async () => {
    mockDetectBitrate.mockRejectedValueOnce(new Error("nothing measured"));

    await build("auto");

    expect(askedBitrate()).toBeUndefined();
  });
});

// A Play command from another client, a Top Shelf or TV recommendation tile and
// a SyncPlay group all present the native player with no quality.
describe("the native player's quality, when the request names none", () => {
  const build = (defaultBitrate: Settings["defaultBitrate"]) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    return buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
        defaultBitrate,
      } as Settings,
      req: { itemId: "item-1", offline: false },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item,
    });
  };

  const askedBitrate = () =>
    jest.mocked(getStreamUrl).mock.calls.at(-1)?.[0].maxStreamingBitrate;

  beforeEach(() => {
    jest.mocked(getStreamUrl).mockClear();
    mockDetectBitrate.mockClear();
  });

  test("is the default one, measured when it is Auto", async () => {
    const built = await build({ key: "Auto", value: undefined });

    expect(mockDetectBitrate).toHaveBeenCalledWith(
      api,
      false,
      expect.objectContaining({ ratio: 0.7 }),
      { linkInUse: false },
    );
    expect(askedBitrate()).toBe(12_000_000);
    expect(built?.seed.bitrateValue).toBe("auto");
  });

  test("is the default one when it is a fixed quality", async () => {
    const built = await build({ key: "8 Mbps", value: 8_000_000 });

    expect(mockDetectBitrate).not.toHaveBeenCalled();
    expect(askedBitrate()).toBe(8_000_000);
    expect(
      built?.config.tracks?.quality?.filter(({ selected }) => selected),
    ).toEqual([expect.objectContaining({ label: "8 Mbps" })]);
  });

  test("is no cap when the default is Max", async () => {
    const built = await build({ key: "Max", value: undefined });

    expect(mockDetectBitrate).not.toHaveBeenCalled();
    expect(askedBitrate()).toBeUndefined();
    expect(built?.seed.bitrateValue).toBe("max");
  });
});

describe("the native player's gestures", () => {
  const gestureOptions = async (gestureSettings: Partial<Settings>) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    const built = await buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
        enableHorizontalSwipeSkip: true,
        enableLeftSideBrightnessSwipe: true,
        enableRightSideVolumeSwipe: true,
        enableHoldToSpeed: true,
        enablePinchToZoom: true,
        enableDoubleTapToSeek: true,
        ...gestureSettings,
      } as Settings,
      req: { itemId: "item-1", offline: false },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item,
    });
    const ui = built?.config.ui;
    return {
      horizontalSwipeSeekEnabled: ui?.horizontalSwipeSeekEnabled,
      brightnessSwipeEnabled: ui?.brightnessSwipeEnabled,
      volumeSwipeEnabled: ui?.volumeSwipeEnabled,
      holdToSpeedEnabled: ui?.holdToSpeedEnabled,
      pinchToZoomEnabled: ui?.pinchToZoomEnabled,
      doubleTapToSeekEnabled: ui?.doubleTapToSeekEnabled,
    };
  };

  const allOn = {
    horizontalSwipeSeekEnabled: true,
    brightnessSwipeEnabled: true,
    volumeSwipeEnabled: true,
    holdToSpeedEnabled: true,
    pinchToZoomEnabled: true,
    doubleTapToSeekEnabled: true,
  };

  // #2217: the native players scrubbed and changed brightness and volume
  // whatever these switches said, because they never reached them.
  test.each([
    ["enableHorizontalSwipeSkip", "horizontalSwipeSeekEnabled"],
    ["enableLeftSideBrightnessSwipe", "brightnessSwipeEnabled"],
    ["enableRightSideVolumeSwipe", "volumeSwipeEnabled"],
  ] as const)("turning off %s turns off only %s", async (setting, option) => {
    expect(await gestureOptions({ [setting]: false })).toEqual({
      ...allOn,
      [option]: false,
    });
  });

  test("keeps every swipe on when the settings are unset", async () => {
    expect(
      await gestureOptions({
        enableHorizontalSwipeSkip: undefined,
        enableLeftSideBrightnessSwipe: undefined,
        enableRightSideVolumeSwipe: undefined,
      }),
    ).toEqual(allOn);
  });

  test("turns every gesture off with the master switch", async () => {
    expect(await gestureOptions({ enablePlayerGestures: false })).toEqual({
      horizontalSwipeSeekEnabled: false,
      brightnessSwipeEnabled: false,
      volumeSwipeEnabled: false,
      holdToSpeedEnabled: false,
      pinchToZoomEnabled: false,
      doubleTapToSeekEnabled: false,
    });
  });
});

// External sidecar subtitles: the config build used to download them inline
// (ExoPlayer), spending up to the whole prefetch budget between the play tap
// and the player appearing on a slow path. It now links cached files
// synchronously, strips the rest and hands them to the coordinator as a
// background plan.
describe("external sidecar subtitles", () => {
  const DELIVERY_URL = "/Videos/item-1/source-1/Subtitles/5/0/Stream.srt";
  const ABSOLUTE_URL = `${SERVER}${DELIVERY_URL}`;
  // Fresh per build: the ExoPlayer pass mutates DeliveryUrl on the streams it
  // strips, and one test's stripped stream must not leak into the next.
  const sidecar = (): MediaStream =>
    ({
      Type: "Subtitle",
      Index: 5,
      Codec: "subrip",
      DisplayTitle: "English (SRT)",
      DeliveryMethod: "External",
      DeliveryUrl: DELIVERY_URL,
    }) as MediaStream;
  const FINAL_URI = `${CACHE}/subtitles/${localSubtitleFileName(
    item,
    "source-1",
    sidecar(),
    ABSOLUTE_URL,
    SERVER,
  )}`;

  const buildWithSidecar = async (stream = sidecar(), subtitleIndex = -1) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/item-1/stream?static=true`,
      sessionId: "session-1",
      mediaSource: {
        Id: "source-1",
        MediaStreams: [{ Type: "Video", Index: 0 }, stream],
      },
    } as Awaited<ReturnType<typeof getStreamUrl>>);

    return buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
      } as Settings,
      req: { itemId: "item-1", offline: false, subtitleIndex },
      getDownloadedItemById: () => undefined,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item,
    });
  };

  beforeEach(() => {
    fakeFiles.clear();
    // Only ExoPlayer gets the sidecar pass; mpv fetches its own sidecars.
    getActivePlayerType.mockReturnValue("exoplayer");
  });

  afterEach(() => {
    getActivePlayerType.mockReturnValue("mpv");
  });

  test("starts an MP4's own subtitle without the size each line carries", async () => {
    getActivePlayerType.mockReturnValue("mpv");
    const modeFor = async (Codec: string, picked = 5) =>
      (await buildWithSidecar({ ...sidecar(), Codec }, picked))?.config
        .subtitleStyle?.assOverride;

    expect(await modeFor("mov_text")).toBe("strip");
    expect(await modeFor("mov_text", -1)).toBe("no");
    expect(await modeFor("subrip")).toBe("no");
  });

  test("negotiates for the engine it plays with", async () => {
    await buildWithSidecar();

    expect(jest.mocked(getStreamUrl).mock.calls.at(-1)?.[0].player).toBe(
      "exoplayer",
    );
  });

  test("does not wait for sidecar downloads — the build starts none", async () => {
    // Never settles: with the old inline prefetch this awaited the download
    // (and started it); the build must return with the sidecar stripped.
    const downloadSpy = jest
      .spyOn(File, "downloadFileAsync")
      .mockReturnValue(new Promise(() => undefined));

    const built = await buildWithSidecar();

    expect(built?.config.stream.externalSubtitles).toBeUndefined();
    // The coordinator gets the remote URL to fetch after the player is up.
    expect(built?.seed.subtitleDelivery.remoteUrls).toEqual({
      5: ABSOLUTE_URL,
    });
    expect(fakeFiles.downloads()).toEqual([]);
    // The spy bypasses the fake file system's download log, so assert on it
    // directly: a detached download would otherwise go unnoticed.
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  test("hands an already-cached sidecar straight to the engine", async () => {
    fakeFiles.add(FINAL_URI);

    const built = await buildWithSidecar();

    expect(built?.config.stream.externalSubtitles).toEqual([FINAL_URI]);
    expect(built?.seed.subtitleDelivery.remoteUrls).toEqual({});
    expect(fakeFiles.downloads()).toEqual([]);
  });

  test("mpv keeps its remote sidecar URLs — it fetches them itself", async () => {
    getActivePlayerType.mockReturnValue("mpv");

    const built = await buildWithSidecar();

    expect(built?.config.stream.externalSubtitles).toEqual([ABSOLUTE_URL]);
    expect(built?.seed.subtitleDelivery.remoteUrls).toEqual({});
  });
});

// The player's Cast button hands the video off to a receiver: only online and with Cast; the player hides it in a
// SyncPlay group.
describe("the native player's Cast button", () => {
  const castButton = async (options: { offline?: boolean } = {}) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);
    const downloaded = {
      item,
      videoFilePath: "file:///downloads/movie.mkv",
      mediaSource: { Id: "source-1", MediaStreams: [] },
      userData: {},
    };

    const built = await buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
      } as Settings,
      req: { itemId: "item-1", offline: options.offline ?? false },
      getDownloadedItemById: () => downloaded as never,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) =>
        bitrate.key === "Auto" ? "Auto" : bitrate.key,
      item,
      outputPickerStrings: { title: "Play on" } as never,
    });
    return built?.config.ui;
  };

  afterEach(() => {
    mockCastAvailable = true;
  });

  test("is offered online, with the sheet's texts", async () => {
    const ui = await castButton();

    expect(ui?.allowCast).toBe(true);
    expect(ui?.outputPickerStrings?.title).toBe("Play on");
  });

  test("is not offered offline", async () => {
    expect((await castButton({ offline: true }))?.allowCast).toBe(false);
  });

  test("is not offered without the Cast module", async () => {
    mockCastAvailable = false;

    expect((await castButton())?.allowCast).toBe(false);
  });
});

describe("a download with a subtitle burned into its video", () => {
  /** The next episode of an offline binge: its tracks come from the language preferences. */
  const openDownload = (
    userData: { isTranscoded: boolean },
    subtitleIndex = 4,
  ) =>
    buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
      } as Settings,
      req: { itemId: "item-1", offline: true, audioIndex: 1, subtitleIndex },
      getDownloadedItemById: () =>
        ({
          item,
          videoFilePath: "file:///downloads/movie.mp4",
          mediaSource: {
            Id: "source-1",
            MediaStreams: [
              {
                Type: "Subtitle",
                Index: 3,
                IsTextSubtitleStream: false,
                DisplayTitle: "English - PGSSUB",
                DeliveryMethod: "Encode",
              },
              {
                Type: "Subtitle",
                Index: 4,
                IsTextSubtitleStream: true,
                DisplayTitle: "French - SUBRIP",
                DeliveryMethod: "External",
                DeliveryUrl: "file:///downloads/movie.fre.srt",
              },
            ],
          },
          userData: {
            ...userData,
            audioStreamIndex: 1,
            subtitleStreamIndex: 3,
          },
        }) as never,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => `${subtitle} (burned in)`,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) => bitrate.key,
      item,
    });

  // The text file drew over the burned-in one, and the menu, which holds the
  // burned-in row alone, had no way to turn it off. Asked for none, the
  // session reported subtitles off with one on the picture.
  test.each([
    ["the text file", 4],
    ["none", -1],
  ])("plays that subtitle alone when asked for %s", async (_, asked) => {
    const built = await openDownload({ isTranscoded: true }, asked);

    expect(built?.seed.subtitleIndex).toBe(3);
  });

  test("leaves the pick alone when the download is the original file", async () => {
    const built = await openDownload({ isTranscoded: false });

    expect(built?.seed.subtitleIndex).toBe(4);
  });
});

describe("the native player's playback position bar", () => {
  test("has a name for TalkBack and VoiceOver", () => {
    const english = i18next.createInstance();
    english.init({
      lng: "en",
      resources: { en: { translation: en } },
      initAsync: false,
    });

    expect(buildNativePlayerStrings(english.t).playbackPosition).toBe(
      "Playback position",
    );
  });
});

describe("the remote player's TV button", () => {
  test("says the session is coming back while it reconnects", () => {
    const english = i18next.createInstance();
    english.init({
      lng: "en",
      resources: { en: { translation: en } },
      initAsync: false,
    });

    expect(buildNativePlayerStrings(english.t).reconnecting).toBe(
      "Reconnecting",
    );
  });
});

// VoiceOver read the symbols' names, "Go To End" on previous and "Go To Start" on next.
describe("the previous and next buttons", () => {
  test("have a name for VoiceOver", () => {
    const english = i18next.createInstance();
    english.init({
      lng: "en",
      resources: { en: { translation: en } },
      initAsync: false,
    });
    const strings = buildNativePlayerStrings(english.t);

    expect([strings.previousEpisode, strings.nextEpisode]).toEqual([
      "Previous episode",
      "Next episode",
    ]);
  });
});

// The remote screen's play button shows a loading ring while the TV buffers, with no image to take a name
// from: VoiceOver reads these instead.
describe("the native player's play button", () => {
  test("has a name for each action, whatever it shows", () => {
    const english = i18next.createInstance();
    english.init({
      lng: "en",
      resources: { en: { translation: en } },
      initAsync: false,
    });

    const strings = buildNativePlayerStrings(english.t);
    expect([strings.play, strings.pause]).toEqual(["Play", "Pause"]);
  });
});

// The player's title bar left the number out for an episode with no season
// number, and read "SnullE1100" when the server sent null.
describe("the line under the player's title", () => {
  test.each([
    ["both numbers", 1, 2, "Example Show · S1E2"],
    ["a special", 0, 2, "Example Show · S0E2"],
    ["no season", undefined, 1100, "Example Show · E1100"],
    ["a null season", null, 1100, "Example Show · E1100"],
    ["no episode", 1, undefined, "Example Show"],
    ["a null episode", 1, null, "Example Show"],
    ["neither", undefined, undefined, "Example Show"],
  ])(
    "for an episode with %s",
    (_name, ParentIndexNumber, IndexNumber, expected) => {
      expect(
        buildMetadata(
          {
            Id: "episode-1",
            Type: "Episode",
            SeriesName: "Example Show",
            ParentIndexNumber,
            IndexNumber,
          },
          api,
        ).subtitle,
      ).toBe(expected);
    },
  );
});

describe("buildOnScreenPeople", () => {
  const people = (list: BaseItemDto["People"]) =>
    buildOnScreenPeople({ ...item, People: list }, api);

  it("sends the actors who have a portrait, each once", () => {
    expect(
      people([
        {
          Id: "a",
          Name: "Ann",
          Role: "Eve",
          Type: "Actor",
          PrimaryImageTag: "t",
        },
        {
          Id: "a",
          Name: "Ann",
          Role: "Eva",
          Type: "Actor",
          PrimaryImageTag: "t",
        },
        { Id: "b", Name: "Bo", Type: "GuestStar", PrimaryImageTag: "u" },
        { Id: "c", Name: "Cy", Type: "Director", PrimaryImageTag: "v" },
        { Id: "d", Name: "Di", Type: "Actor" },
      ]),
    ).toEqual([
      {
        id: "a",
        name: "Ann",
        role: "Eve",
        imageUrl: expect.stringContaining("/Items/a/Images/Primary?"),
      },
      {
        id: "b",
        name: "Bo",
        role: undefined,
        imageUrl: expect.stringContaining("tag=u"),
      },
    ]);
  });

  it("sends nobody for an item without a cast", () => {
    expect(people(undefined)).toEqual([]);
  });

  it("stops at the most the player compares a face with", () => {
    const crowd = Array.from({ length: MAX_ON_SCREEN_PEOPLE + 5 }, (_, i) => ({
      Id: `p${i}`,
      Name: `Person ${i}`,
      Type: "Actor" as const,
      PrimaryImageTag: "t",
    }));
    const sent = people(crowd);

    expect(sent).toHaveLength(MAX_ON_SCREEN_PEOPLE);
    expect(sent[0].id).toBe("p0");
  });
});

// Only the Apple player finds faces, and a download has no portraits to compare them with.
describe("the cast in the native player's config", () => {
  const cast: BaseItemDto["People"] = [
    { Id: "a", Name: "Ann", Type: "Actor", PrimaryImageTag: "t" },
  ];
  const sentPeople = async (options: { offline?: boolean } = {}) => {
    jest.mocked(getStreamUrl).mockResolvedValue({
      url: `${SERVER}/Videos/1/stream.mkv`,
      sessionId: "session-1",
      mediaSource: { Id: "source-1", MediaStreams: [] },
    } as Awaited<ReturnType<typeof getStreamUrl>>);
    const withCast = { ...item, People: cast };
    const built = await buildNativePlayerConfig({
      api,
      userId: "user-1",
      settings: {
        playbackSpeedPerShow: {},
        playbackSpeedPerMedia: {},
      } as Settings,
      req: { itemId: "item-1", offline: options.offline ?? false },
      getDownloadedItemById: () =>
        ({
          item: withCast,
          videoFilePath: "file:///downloads/movie.mkv",
          mediaSource: { Id: "source-1", MediaStreams: [] },
          userData: {},
        }) as never,
      strings: {} as NativePlayerStrings,
      originalLabel: "Original",
      burnedInLabel: (subtitle: string) => subtitle,
      trackTags: { forced: "Forced", default: "Default", external: "External" },
      qualityLabel: (bitrate: { key: string }) => bitrate.key,
      item: withCast,
    });
    expect(built).toBeTruthy();
    return built?.config.people;
  };

  afterEach(() => jest.restoreAllMocks());

  it("goes along on iOS, online", async () => {
    expect((await sentPeople())?.map((person) => person.id)).toEqual(["a"]);
  });

  it("stays behind offline", async () => {
    expect(await sentPeople({ offline: true })).toBeUndefined();
  });

  it("stays behind on Android", async () => {
    jest.replaceProperty(Platform, "OS", "android");

    expect(await sentPeople()).toBeUndefined();
  });
});
