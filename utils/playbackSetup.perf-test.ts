import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { measureFunction } from "reassure";
import type { Settings } from "./atoms/settings";
import { getDefaultPlaySettings } from "./jellyfin/getDefaultPlaySettings";
import type { PlayerSubtitleTrack } from "./jellyfin/subtitleUtils";
import { resolveSubtitleTrack } from "./jellyfin/subtitleUtils";
import {
  AudioStreamRanker,
  StreamRanker,
  SubtitleStreamRanker,
} from "./streamRanker";
import { buildAudioMenu, buildSubtitleMenu } from "./subtitles/trackMenu";

// Playback setup on a track-heavy release: eight audio tracks and sixty
// subtitles, the profile a remux with every language kept reaches. Choosing a
// default, carrying the previous episode's tracks, building the track menus,
// and resolving a pick against the player's real track list all walk these
// lists per press.

const audio = (index: number, language: string): MediaStream => ({
  Type: "Audio",
  Index: index,
  Language: language,
  Codec: "aac",
  DisplayTitle: `${language} AAC ${index}`,
});

const sub = (index: number, language: string, title?: string): MediaStream => ({
  Type: "Subtitle",
  Index: index,
  Language: language,
  Codec: "subrip",
  DisplayTitle: title ?? `${language} SRT ${index}`,
  Title: title,
});

const SUBS = 60;
const LANGUAGES = ["eng", "fra", "deu", "spa", "por", "ita"];
const EPISODES_PER_LANGUAGE = SUBS / LANGUAGES.length;

const streams: MediaStream[] = [
  ...LANGUAGES.flatMap((language, position) =>
    Array.from({ length: EPISODES_PER_LANGUAGE }, (_, variant) =>
      sub(
        position * 100 + variant,
        language,
        variant === 0 ? "SDH" : undefined,
      ),
    ),
  ),
  ...LANGUAGES.map((language, position) => audio(600 + position, language)),
];

const source = (streamsOf: MediaStream[]): MediaSourceInfo => ({
  Id: "src-1",
  MediaStreams: streamsOf,
  DefaultAudioStreamIndex: 600,
  DefaultSubtitleStreamIndex: -1,
});

const item: BaseItemDto = {
  Id: "ep-1",
  Type: "Episode",
  SeriesId: "series-1",
  MediaSources: [source(streams)],
};

// A previous episode whose same-language tracks sit at other indexes.
const previousSource = source(
  streams.map((stream) => ({ ...stream, Index: (stream.Index ?? 0) + 7 })),
);
// The previous pick's index inside previousSource: the fifth "fra" subtitle
// and the "ita" audio, each shifted by seven from this episode's.
const PREV_SUB_INDEX = 105 + 7;
const PREV_AUDIO_INDEX = 600 + 7;

const settings = {
  rememberAudioSelections: true,
  rememberSubtitleSelections: true,
} as Settings;

// The player's own list enumerates the embedded tracks with their container
// tags; the resolver matches by identity, not position.
const playerTracks: PlayerSubtitleTrack[] = streams
  .filter((stream) => stream.Type === "Subtitle")
  .map((stream, index) => ({
    id: index + 1,
    language: stream.Language ?? undefined,
    title: stream.Title ?? undefined,
  }));

// Twelve embedded tracks share the "eng" identity, so resolving one runs the
// group-ordinal pass: each same-identity stream is matched against the whole
// player list.
const ENG_INDEX = LANGUAGES.indexOf("eng") * 100 + 5;

const ITERATIONS = 2;

test("playback setup on a track-heavy episode", async () => {
  // Jest's console wrapper captures a stack trace per debug call; in
  // production the ranker's log lines are near-free. Silence them so the
  // measure is the ranking, not the test runner's console plumbing.
  jest.spyOn(console, "debug").mockImplementation(() => {});

  await measureFunction(
    () => {
      for (let i = 0; i < ITERATIONS; i++) {
        // Initial play: defaults + language preferences + series memory.
        getDefaultPlaySettings(item, settings);
        // Sequential play: the previous episode's tracks carried over.
        getDefaultPlaySettings(item, settings, {
          indexes: {
            audioIndex: PREV_AUDIO_INDEX,
            subtitleIndex: PREV_SUB_INDEX,
          },
          source: previousSource,
        });

        // The ranker a caller uses directly for one carry-over.
        const ranker = new StreamRanker(new SubtitleStreamRanker());
        ranker.rankStream(PREV_SUB_INDEX, previousSource, streams, {
          DefaultSubtitleStreamIndex: -1,
          matched: false,
        });
        new StreamRanker(new AudioStreamRanker()).rankStream(
          PREV_AUDIO_INDEX,
          previousSource,
          streams,
          { DefaultAudioStreamIndex: undefined, matched: false },
        );

        buildSubtitleMenu(streams, {
          selectedIndex: ENG_INDEX,
          offLabel: "Off",
          isTranscoding: false,
        });
        buildAudioMenu(streams, {
          selectedIndex: 600,
          isTranscoding: false,
          originalLabel: "Original",
        });

        resolveSubtitleTrack({
          subtitleStreams: streams,
          jellyfinSubtitleIndex: ENG_INDEX,
          playerTracks,
          isTranscoding: false,
        });
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
