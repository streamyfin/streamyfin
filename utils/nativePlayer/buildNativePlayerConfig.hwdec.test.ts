import type { TFunction } from "i18next";
import type { DownloadedItem } from "@/providers/Downloads/types";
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
// Auto, the default quality, measures the server through NetInfo, which has
// no native module here; these specs are not about the quality, so the
// measure finds nothing and the stream is asked for as under Max.
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: async () => undefined,
}));
jest.mock("@/utils/customHeaders", () =>
  jest.requireActual("@/test-utils/customHeaders").customHeadersModule(),
);

// The sidecar pass reaches expo-file-system (its own spec); here only
// whether the builder asks for it, and for which subtitle, matters.
jest.mock("./externalSubtitles", () => ({
  linkCachedSubtitleDeliveryUrls: jest.fn(() => ({})),
}));
// An Android phone: the only place the setting applies.
stubReactNative({ OS: "android", isTV: false });

// Required after the platform is set, not imported: settings.ts reads
// Platform once, when the module is evaluated.
const { buildNativePlayerConfig } =
  require("./buildNativePlayerConfig") as typeof import("./buildNativePlayerConfig");
const { buildNativePlayerStrings } =
  require("./buildNativePlayerConfig") as typeof import("./buildNativePlayerConfig");
const { defaultValues } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");

const strings = buildNativePlayerStrings(
  ((key: string) => key) as unknown as TFunction,
);

const item = { Id: "item-1", Type: "Movie", Name: "A Movie" };
const mediaSource = {
  Id: "ms-1",
  Name: "8K",
  Path: "/media/movie.mkv",
  Protocol: "File",
  Container: "mkv",
  MediaStreams: [{ Type: "Video", Index: 0, Width: 7680, Height: 4320 }],
};

type Params = Parameters<typeof buildNativePlayerConfig>[0];

const hwdec = async (
  settings: Partial<Params["settings"]>,
  source: object = mediaSource,
  downloaded?: { isTranscoded: boolean },
) => {
  const api = makeApi();
  api.mock.onGet(/\/Items\/item-1\?userId=user-1$/).reply(200, item);
  api.mock
    .onPost(/\/Items\/item-1\/PlaybackInfo$/)
    .reply(200, { PlaySessionId: "session-1", MediaSources: [source] });
  const result = await buildNativePlayerConfig({
    api,
    userId: "user-1",
    settings: { ...defaultValues, ...settings },
    req: { itemId: "item-1", offline: Boolean(downloaded) },
    getDownloadedItemById: () =>
      downloaded
        ? ({
            item,
            mediaSource: source,
            videoFilePath: "file:///downloads/movie.mp4",
            userData: { ...downloaded, audioStreamIndex: 0 },
          } as unknown as DownloadedItem)
        : undefined,
    strings,
    originalLabel: "Original",
    burnedInLabel: (subtitle: string) => subtitle,
    trackTags: { forced: "Forced", default: "Default", external: "External" },
    qualityLabel: (bitrate: { key: string }) => bitrate.key,
  });
  expect(result?.config.engine).toBe("mpv");
  return result?.config.stream.hwdec;
};

describe("how an Android phone hands an 8K file to the screen", () => {
  test("copies it by default", async () => {
    expect(await hwdec({})).toBe("copy");
  });

  test("goes direct under Automatic", async () => {
    expect(await hwdec({ mpvHwdecMode: "auto" })).toBe("direct");
  });

  // The server says the size of the file, not of what it converts it to.
  test("copies it under Automatic once it is converted", async () => {
    const converted = {
      ...mediaSource,
      TranscodingUrl:
        "/videos/item-1/master.m3u8?MediaSourceId=ms-1&MaxWidth=3840&MaxHeight=3840",
    };
    expect(await hwdec({ mpvHwdecMode: "auto" }, converted)).toBe("copy");
  });

  test("goes direct under Automatic when only its sound is converted", async () => {
    const copied = {
      ...mediaSource,
      TranscodingUrl:
        "/videos/item-1/master.m3u8?MediaSourceId=ms-1&TranscodeReasons=AudioCodecNotSupported",
    };
    expect(await hwdec({ mpvHwdecMode: "auto" }, copied)).toBe("direct");
  });

  // isTranscoded only says that the answer had no Content-Length: a proxy can
  // take it off an original file, or add one to a converted file.
  describe.each([true, false])(
    "a download, isTranscoded %s",
    (isTranscoded) => {
      const downloaded = (query?: string) =>
        hwdec(
          { mpvHwdecMode: "auto" },
          {
            ...mediaSource,
            TranscodingUrl:
              query && `/videos/item-1/stream.mp4?MediaSourceId=ms-1&${query}`,
          },
          { isTranscoded },
        );

      test("goes direct when it is the original file", async () => {
        expect(await downloaded()).toBe("direct");
      });

      test("is copied when its picture was converted", async () => {
        expect(await downloaded("MaxWidth=3840&MaxHeight=3840")).toBe("copy");
      });

      test("goes direct when only its sound was converted", async () => {
        expect(
          await downloaded("TranscodeReasons=AudioCodecNotSupported"),
        ).toBe("direct");
      });
    },
  );
});
