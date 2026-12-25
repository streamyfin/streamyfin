import type { TFunction } from "i18next";
import { makeApi } from "@/test-utils/jellyfinApi";
import { stubReactNative } from "@/test-utils/reactNative";

// BitrateSelector is a React component module; only the BITRATES table matters.
jest.mock("@/components/BitrateSelector", () => ({
  BITRATES: [{ key: "Max", value: undefined }],
}));
// The api atoms read react-native-device-info (native at test time);
// settings.ts only reads the atoms.
jest.mock("@/utils/atoms/api", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("jotai").atom(null),
}));
// The log module reaches Sentry and MMKV, so it is stubbed with the surface
// settings.ts and what it imports actually call.
jest.mock("@/utils/log", () => ({
  writeToLog: () => undefined,
  logAndCaptureError: () => undefined,
  writeInfoLog: () => undefined,
  writeErrorLog: () => undefined,
  writeDebugLog: () => undefined,
  readFromLog: () => [],
  useLog: () => ({ logs: [], clearLogs: () => undefined }),
  LogProvider: ({ children }: { children: unknown }) => children,
  default: jest.requireActual("jotai").atom([]),
}));
// The custom-header barrel touches MMKV and SecureStore; the shared double
// keeps the pure helpers real.
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

// Android: the platform whose native chrome reads the flag.
stubReactNative({ OS: "android", isTV: false });

// Required after the platform is set, not imported: settings.ts reads
// Platform once, when the module is evaluated.
const { buildNativePlayerConfig, buildNativePlayerStrings } =
  require("./buildNativePlayerConfig") as typeof import("./buildNativePlayerConfig");
const { defaultValues } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");

const strings = buildNativePlayerStrings(
  ((key: string) => key) as unknown as TFunction,
);

// What a tuner gives for a channel: a transport stream with no end, opened
// for this play and closed with it.
const liveSource = {
  Id: "live-1",
  Name: "Channel",
  Path: "http://tuner/stream.ts",
  Protocol: "Http",
  Container: "ts",
  IsInfiniteStream: true,
  LiveStreamId: "live-stream-1",
  SupportsDirectStream: true,
  MediaStreams: [{ Type: "Video", Index: 0, Width: 1920, Height: 1080 }],
};

const fileSource = {
  Id: "ms-1",
  Name: "Direct",
  Path: "/media/movie.mkv",
  Protocol: "File",
  Container: "mkv",
  MediaStreams: [{ Type: "Video", Index: 0, Width: 1920, Height: 1080 }],
};

const build = async (
  item: Record<string, unknown>,
  playbackInfo: { itemId: string; source: Record<string, unknown> },
  playbackPositionTicks?: number,
) => {
  const api = makeApi();
  api.mock
    .onGet(new RegExp(`/Items/${item.Id}\\?userId=user-1$`))
    .reply(200, item);
  // A program's negotiation carries its options in the query.
  api.mock
    .onPost(new RegExp(`/Items/${playbackInfo.itemId}/PlaybackInfo(\\?.*)?$`))
    .reply(200, {
      PlaySessionId: "session-1",
      MediaSources: [playbackInfo.source],
    });
  const result = await buildNativePlayerConfig({
    api,
    userId: "user-1",
    settings: defaultValues,
    req: { itemId: String(item.Id), offline: false, playbackPositionTicks },
    getDownloadedItemById: () => undefined,
    strings,
    originalLabel: "Original",
    burnedInLabel: (subtitle: string) => subtitle,
    qualityLabel: (bitrate: { key: string }) => bitrate.key,
    trackTags: { forced: "Forced", default: "Default", external: "External" },
  });
  return { result, request: api.mock.history.post[0] };
};

// The native chrome never sees the item, only this flag. Without it a channel
// opened as a film: a bar over the few seconds read so far, an end time, and
// seeks offered on screen, to a headset and on the lock screen.
describe("a Live TV stream is marked live", () => {
  test("a channel starts at zero even when the request carries a position", async () => {
    const { result, request } = await build(
      {
        Id: "channel-1",
        Type: "TvChannel",
        Name: "A Channel",
        UserData: { PlaybackPositionTicks: 20_000_000 },
      },
      { itemId: "channel-1", source: liveSource },
      30_000_000,
    );
    expect(JSON.parse(request.data).StartTimeTicks).toBe(0);
    expect(result?.config.stream).toMatchObject({
      isLive: true,
      startPositionSec: 0,
    });
    expect(result?.seed.startTicks).toBe(0);
  });

  // A program negotiates and plays the channel it airs on.
  test("a program starts at zero even when it has a stored position", async () => {
    const { result } = await build(
      {
        Id: "program-1",
        Type: "Program",
        Name: "A Program",
        ChannelId: "channel-1",
        UserData: { PlaybackPositionTicks: 20_000_000 },
      },
      { itemId: "channel-1", source: liveSource },
    );
    expect(result?.config.stream).toMatchObject({
      isLive: true,
      startPositionSec: 0,
    });
    expect(result?.seed.startTicks).toBe(0);
  });

  test("a movie resumes at its stored position", async () => {
    const { result, request } = await build(
      {
        Id: "movie-1",
        Type: "Movie",
        Name: "A Movie",
        UserData: { PlaybackPositionTicks: 20_000_000 },
      },
      { itemId: "movie-1", source: fileSource },
    );
    expect(JSON.parse(request.data).StartTimeTicks).toBe(20_000_000);
    expect(result?.config.stream).toMatchObject({
      isLive: false,
      startPositionSec: 2,
    });
    expect(result?.seed.startTicks).toBe(20_000_000);
  });
});

test("the chrome gets the label of its LIVE badge", () => {
  expect(strings.live).toBe("player.live");
});
