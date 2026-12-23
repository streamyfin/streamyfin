import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { measureAsyncFunction } from "reassure";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";

// buildNativePlayerConfig resolves stream/artwork headers through the custom
// header store, and externalSubtitles.ts reads the file system at module
// level.
jest.mock(
  "expo-secure-store",
  () => jest.requireActual("@/test-utils/secureStore").secureStoreModule,
);
jest.mock("expo-file-system", () =>
  jest.requireActual("@/test-utils/fileSystemModule"),
);

import { makeApi } from "@/test-utils/jellyfinApi";
import type { Settings } from "@/utils/atoms/settings";
import { AudioTranscodeMode } from "@/utils/atoms/settings";
import {
  buildNativePlayerConfig,
  buildNativePlayerStrings,
} from "./buildNativePlayerConfig";

// The launch of a movie with a lot going on: forty chapters, a 720-sheet
// trickplay resolution, and a media source carrying eight audio tracks and
// thirty-six server-delivered sidecar subtitles — the release a remux with
// every kept language reaches. Negotiation, headers, chapters, trickplay
// sheets and the track menus all happen before the native player can be
// presented.

const SUBTITLES = 36;
const AUDIO_TRACKS = 8;
const CHAPTERS = 40;
const TILE_SHEETS = 24;

const subtitle = (index: number, language: string): MediaStream => ({
  Type: "Subtitle",
  Index: index,
  Language: language,
  Codec: "subrip",
  DisplayTitle: `${language} SRT ${index}`,
  IsExternal: true,
  DeliveryMethod: "External",
  DeliveryUrl: `/Videos/movie-1/src-1/Subtitles/${index}/0/Stream.srt`,
});

const audio = (index: number, language: string): MediaStream => ({
  Type: "Audio",
  Index: index,
  Language: language,
  Codec: "aac",
  Channels: 6,
  DisplayTitle: `${language} 5.1 AAC`,
  IsDefault: index === 100,
});

const video: MediaStream = {
  Type: "Video",
  Index: 0,
  Codec: "hevc",
  Width: 3840,
  Height: 2160,
  RealFrameRate: 23.976,
};

const LANGUAGES = ["eng", "fra", "deu", "spa", "por", "ita"];

const mediaSource: MediaSourceInfo = {
  Id: "src-1",
  MediaStreams: [
    video,
    ...Array.from({ length: SUBTITLES }, (_, index) =>
      subtitle(index + 1, LANGUAGES[index % LANGUAGES.length]),
    ),
    ...Array.from({ length: AUDIO_TRACKS }, (_, index) =>
      audio(100 + index, LANGUAGES[index % LANGUAGES.length]),
    ),
  ],
  DefaultAudioStreamIndex: 100,
  DefaultSubtitleStreamIndex: -1,
};

const item: BaseItemDto = {
  Id: "movie-1",
  Type: "Movie",
  Name: "Measured Movie",
  ProductionYear: 2025,
  RunTimeTicks: 7_200 * JELLYFIN_TICKS_PER_SECOND,
  MediaSources: [mediaSource],
  Chapters: Array.from({ length: CHAPTERS }, (_, index) => ({
    Name: `Chapter ${index + 1}`,
    StartPositionTicks:
      (index * (7_200 * JELLYFIN_TICKS_PER_SECOND)) / CHAPTERS,
  })),
  Trickplay: {
    "movie-1": {
      "320": {
        Interval: 10_000,
        TileWidth: 10,
        TileHeight: 10,
        Width: 320,
        Height: 180,
        ThumbnailCount: 10 * 10 * TILE_SHEETS,
      },
    },
  },
};

const settings = {
  defaultBitrate: { key: "20 Mbps", value: 20_000_000 },
  audioTranscodeMode: AudioTranscodeMode.AllowAll,
  forwardSkipTime: 15,
  rewindSkipTime: 15,
  defaultPlaybackSpeed: 1.0,
  playbackSpeedPerShow: {},
  playbackSpeedPerMedia: {},
  mpvCacheEnabled: "yes",
  mpvCacheSeconds: 30,
  mpvDemuxerMaxBytes: 150,
  mpvDemuxerMaxBackBytes: 75,
} as unknown as Settings;

const strings = buildNativePlayerStrings(((key: string) => key) as TFunction);

const ITERATIONS = 5;

test("native player config for a track-heavy movie", async () => {
  const api = makeApi();
  // PlaybackInfo is the only request left on the path once the item and the
  // bitrate cap are supplied, as an episode switch does.
  api.mock.onPost(/PlaybackInfo/).reply(200, {
    PlaySessionId: "play-session-1",
    MediaSources: [mediaSource],
  });

  await measureAsyncFunction(
    async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        const built = await buildNativePlayerConfig({
          api,
          userId: "user-1",
          settings,
          req: {
            itemId: item.Id ?? "movie-1",
            audioIndex: 100,
            subtitleIndex: 5,
            offline: false,
          },
          getDownloadedItemById: () => undefined,
          strings,
          originalLabel: "Original",
          burnedInLabel: (subtitle: string) => subtitle,
          trackTags: {
            forced: "Forced",
            default: "Default",
            external: "External",
          },
          qualityLabel: (bitrate) => bitrate.key,
          item,
          // The stream being replaced was negotiated at this cap: no Auto
          // measurement on the swap path.
          maxStreamingBitrate: { value: 20_000_000 },
        });
        if (!built) throw new Error("config build failed");
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
