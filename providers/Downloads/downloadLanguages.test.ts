import type {
  BaseItemDto,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { SubtitlePlaybackMode } from "@jellyfin/sdk/lib/generated-client/models";
import { clearMmkv } from "@/test-utils/mmkv";
import type { Settings } from "@/utils/atoms/settings";
import { textCollator } from "@/utils/collation";
import type { LanguagePicks } from "@/utils/jellyfin/getDefaultPlaySettings";
import { rememberSeriesTrack } from "@/utils/seriesTrackMemory";
import {
  languageChoices,
  missingLanguage,
  type TrackKind,
} from "./downloadLanguages";

const NAMES: Record<string, string> = {
  eng: "English",
  ger: "German",
  deu: "German",
  swe: "Swedish",
  dan: "Danish",
};
const nameOf = (language: string) => NAMES[language] ?? language;

const forced = (language: string): Partial<MediaStream> => ({
  Language: language,
  IsForced: true,
});

/** Tracks in file order; the first audio track is the default, no subtitle is. */
const episode = (
  number: number,
  audio: (string | Partial<MediaStream>)[],
  subtitles: (string | Partial<MediaStream>)[] = [],
  defaults: { audio?: number; subtitle?: number } = {},
): BaseItemDto => {
  const streams = [
    ...audio.map((a) => ({ Type: "Audio" as const, a })),
    ...subtitles.map((a) => ({ Type: "Subtitle" as const, a })),
  ].map(({ Type, a }, index) => ({
    Type,
    Index: index + 1,
    ...(typeof a === "string" ? { Language: a } : a),
  }));
  return {
    Id: `episode-${number}`,
    Type: "Episode",
    SeriesId: "series-1",
    IndexNumber: number,
    MediaSources: [
      {
        Id: `source-${number}`,
        DefaultAudioStreamIndex: defaults.audio ?? 1,
        DefaultSubtitleStreamIndex: defaults.subtitle ?? -1,
        MediaStreams: streams,
      },
    ],
  };
};

const choices = (
  items: BaseItemDto[],
  kind: TrackKind,
  picks: LanguagePicks = {},
  settings: Partial<Settings> | null = null,
) =>
  languageChoices({
    items,
    settings: settings as Settings | null,
    picks,
    kind,
    nameOf,
    collator: textCollator("en"),
  });

const counts = (result: ReturnType<typeof choices>) =>
  result.options.map(({ key, episodes }) => [key, episodes]);

beforeEach(() => clearMmkv());

describe("languageChoices", () => {
  test("counts the episodes that have each language, the default first", () => {
    const result = choices(
      [
        episode(1, ["eng", "dan", "swe"]),
        episode(2, ["eng", "swe"]),
        episode(3, ["eng"]),
      ],
      "audio",
    );

    expect(counts(result)).toEqual([
      ["eng", 3],
      ["swe", 2],
      ["dan", 1],
    ]);
    expect(result.total).toBe(3);
    expect(result.byDefault).toEqual({ language: "eng" });
  });

  test("sorts languages as common as each other by name", () => {
    const result = choices([episode(1, ["eng", "swe", "ger"])], "audio");
    expect(counts(result).map(([key]) => key)).toEqual(["eng", "ger", "swe"]);
  });

  test("counts one language once, however the files spell it", () => {
    const result = choices(
      [
        episode(1, ["ger"]),
        episode(2, ["deu"]),
        episode(3, ["de"]),
        episode(4, ["ger", "ger"]),
      ],
      "audio",
    );
    expect(counts(result)).toEqual([["ger", 4]]);
  });

  // The pick itself takes such a track, so a lower count would be wrong.
  test("counts a track without a region for the region's own language", () => {
    const result = choices(
      [episode(1, ["pt-BR"]), episode(2, ["por"]), episode(3, ["pt-PT"])],
      "audio",
    );
    expect(Object.fromEntries(counts(result))).toEqual({
      "por-br": 2,
      por: 3,
      "por-pt": 2,
    });
  });

  test("offers no track without a language", () => {
    const result = choices(
      [episode(1, ["und", "eng"]), episode(2, [{}, "eng"])],
      "audio",
    );
    expect(counts(result)).toEqual([["eng", 2]]);
    // Both start on the unnamed track, which no row can stand for.
    expect(result.byDefault).toBeUndefined();
  });

  test("leaves the placeholders of missing episodes out of the count", () => {
    const placeholder = {
      Id: "episode-2",
      Type: "Episode" as const,
      LocationType: "Virtual" as const,
    };
    const result = choices([episode(1, ["eng"]), placeholder], "audio");
    expect(result.total).toBe(1);
  });

  test("tells no shared default when the episodes start on different ones", () => {
    const result = choices(
      [episode(1, ["eng", "swe"]), episode(2, ["swe", "eng"])],
      "audio",
    );
    expect(result.byDefault).toBeUndefined();
  });

  test("offers no subtitles first, and forced ones apart", () => {
    const result = choices(
      [
        episode(1, ["eng"], ["swe", forced("swe")]),
        episode(2, ["eng"], ["swe"]),
      ],
      "subtitle",
    );
    expect(counts(result)).toEqual([
      ["off", 2],
      ["swe", 2],
      ["swe forced", 1],
    ]);
    expect(result.byDefault).toBe("off");
  });

  // The server starts an episode on its forced track, which made that row the
  // most common default and put it above the full one.
  test("puts a forced row under the full one of its language", () => {
    const result = choices(
      [
        episode(1, ["eng"], ["dan", "eng", forced("eng")], { subtitle: 4 }),
        episode(2, ["eng"], ["dan", "eng", forced("ger")], { subtitle: 4 }),
      ],
      "subtitle",
    );
    expect(counts(result).map(([key]) => key)).toEqual([
      "off",
      "dan",
      "eng",
      "eng forced",
      "ger forced",
    ]);
  });

  test("offers nothing for episodes without subtitles", () => {
    expect(choices([episode(1, ["eng"])], "subtitle").options).toEqual([]);
  });

  // Smart turns subtitles on only for audio in another language, so what the
  // episodes get by default follows the audio picked in the same sheet.
  test("reads the subtitle default with the audio picked", () => {
    const items = [
      episode(1, ["eng", "ger"], ["eng"]),
      episode(2, ["eng", "ger"], ["eng"]),
    ];
    const smart: Partial<Settings> = {
      subtitleMode: SubtitlePlaybackMode.Smart,
      defaultSubtitleLanguage: {
        ThreeLetterISOLanguageName: "eng",
      } as Settings["defaultSubtitleLanguage"],
    };

    expect(choices(items, "subtitle", {}, smart).byDefault).toBe("off");
    expect(
      choices(items, "subtitle", { audio: { language: "ger" } }, smart)
        .byDefault,
    ).toEqual({ language: "eng" });
  });
});

describe("missingLanguage", () => {
  const missing = (
    items: BaseItemDto[],
    kind: TrackKind,
    picks: LanguagePicks,
    settings: Partial<Settings> | null = null,
  ) => {
    const result = missingLanguage({
      items,
      settings: settings as Settings | null,
      picks,
      kind,
    });
    return (
      result && {
        episodes: result.items.map((item) => item.IndexNumber),
        fallback: result.fallback,
      }
    );
  };

  test("says nothing without a pick, or when every episode has it", () => {
    const items = [episode(1, ["eng", "ger"]), episode(2, ["eng", "deu"])];
    expect(missing(items, "audio", {})).toBeUndefined();
    expect(
      missing(items, "audio", { audio: { language: "ger" } }),
    ).toBeUndefined();
  });

  test("lists the episodes without it and the language they get instead", () => {
    const items = [
      episode(1, ["eng", "ger"]),
      episode(2, ["eng"]),
      episode(3, ["eng"]),
    ];
    expect(missing(items, "audio", { audio: { language: "ger" } })).toEqual({
      episodes: [2, 3],
      fallback: { language: "eng" },
    });
  });

  test("names no language when those episodes get different ones", () => {
    const items = [episode(1, ["eng"]), episode(2, ["dan"])];
    expect(missing(items, "audio", { audio: { language: "ger" } })).toEqual({
      episodes: [1, 2],
      fallback: undefined,
    });
  });

  // The server has not read the file yet: it is downloaded all the same.
  test("counts an episode whose tracks are not known", () => {
    const unread = {
      Id: "episode-2",
      Type: "Episode" as const,
      IndexNumber: 2,
    };
    const items = [episode(1, ["ger"]), unread];
    expect(choices(items, "audio").total).toBe(2);
    expect(missing(items, "audio", { audio: { language: "ger" } })).toEqual({
      episodes: [2],
      fallback: undefined,
    });
  });

  test("says when an episode without the subtitles gets none", () => {
    const items = [episode(1, ["eng"], ["swe"]), episode(2, ["eng"], ["eng"])];
    expect(
      missing(items, "subtitle", { subtitle: { language: "swe" } }),
    ).toEqual({ episodes: [2], fallback: "off" });
  });

  // A forced track only covers the lines in a foreign language: getting it
  // for full subtitles, or the other way round, is not what was picked.
  test("keeps forced and full subtitles apart", () => {
    const items = [episode(1, ["eng"], ["swe"])];
    const onlyForced = [episode(1, ["eng"], [forced("swe")])];
    expect(
      missing(items, "subtitle", {
        subtitle: { language: "swe", forced: true },
      }),
    ).toBeDefined();
    expect(
      missing(onlyForced, "subtitle", { subtitle: { language: "swe" } }),
    ).toBeDefined();
  });

  test("falls back to what the series remembers, as without a pick", () => {
    rememberSeriesTrack("series-1", { audioLang: "dan" });
    expect(
      missing(
        [episode(1, ["eng", "dan"])],
        "audio",
        { audio: { language: "ger" } },
        { rememberAudioSelections: true },
      ),
    ).toEqual({ episodes: [1], fallback: { language: "dan" } });
  });

  test("has nothing to say about subtitles turned off", () => {
    expect(
      missing([episode(1, ["eng"], ["swe"])], "subtitle", { subtitle: "off" }),
    ).toBeUndefined();
  });
});
