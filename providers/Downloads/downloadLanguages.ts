import type {
  BaseItemDto,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { Settings } from "@/utils/atoms/settings";
import {
  getDefaultPlaySettings,
  type LanguagePick,
  type LanguagePicks,
} from "@/utils/jellyfin/getDefaultPlaySettings";
import { langEq, languageKey } from "@/utils/jellyfin/subtitleUtils";
import { UNSHOWN_LANGUAGE_CODES } from "@/utils/jellyfin/trackLabel";

/**
 * The languages a download of several episodes can be asked for in. Episodes
 * share no stream index, so the sheet picks a language and every episode takes
 * its own track in it (getDefaultPlaySettings, `languages`).
 */

export type TrackKind = "audio" | "subtitle";

export const NO_SUBTITLES = "off";

export interface LanguageOption {
  /** Tells the rows apart, {@link NO_SUBTITLES} included. */
  key: string;
  pick: LanguagePick | typeof NO_SUBTITLES;
  /** How many of the episodes have a track for it. */
  episodes: number;
}

export interface LanguageChoices {
  options: LanguageOption[];
  /** How many episodes there are, what the counts are out of. */
  total: number;
  /** What every episode gets without a pick. Unset when they differ. */
  byDefault?: LanguageOption["pick"];
}

export interface MissingLanguage {
  pick: LanguagePick;
  /** The episodes without a track for the pick. */
  items: BaseItemDto[];
  /** What they get instead, when it is the same for all and has a name. */
  fallback?: LanguageOption["pick"];
}

const STREAM_TYPE = { audio: "Audio", subtitle: "Subtitle" } as const;

const forcedKey = (key: string) => `${key} forced`;

export const pickKey = (pick: LanguageOption["pick"]): string => {
  if (pick === NO_SUBTITLES) return NO_SUBTITLES;
  const key = languageKey(pick.language);
  return pick.forced ? forcedKey(key) : key;
};

/** The language a track is picked by, or undefined when it has none. */
export const pickOf = (
  stream: MediaStream | undefined,
  kind: TrackKind,
): LanguagePick | undefined => {
  const language = stream?.Language;
  // "und" and its like name no language, so there is nothing to pick by.
  if (!language || UNSHOWN_LANGUAGE_CODES.has(language.toLowerCase())) {
    return undefined;
  }
  return kind === "subtitle" && stream?.IsForced
    ? { language, forced: true }
    : { language };
};

/** The version a batch downloads, as getDefaultPlaySettings picks it. */
const streamsOf = (item: BaseItemDto): MediaStream[] =>
  item.MediaSources?.[0]?.MediaStreams ?? [];

/**
 * Without the placeholders of missing episodes: they have no tracks to count.
 * A file the server has not read yet has none either, but it is downloaded.
 */
const withFile = (items: BaseItemDto[]) =>
  items.filter((item) => item.LocationType !== "Virtual");

/** What one episode downloads with, and undefined when its track has no language. */
const outcomeOf = (
  item: BaseItemDto,
  settings: Settings | null,
  picks: LanguagePicks,
  kind: TrackKind,
): LanguageOption["pick"] | undefined => {
  const { audioIndex, subtitleIndex } = getDefaultPlaySettings(item, settings, {
    languages: picks,
  });
  const index = kind === "audio" ? audioIndex : subtitleIndex;
  const stream = streamsOf(item).find(
    (s) => s.Type === STREAM_TYPE[kind] && s.Index === index,
  );
  if (!stream && kind === "subtitle") return NO_SUBTITLES;
  return pickOf(stream, kind);
};

/** The one value they all have, by key; undefined when they differ or one has none. */
const shared = (
  outcomes: (LanguageOption["pick"] | undefined)[],
): LanguageOption["pick"] | undefined => {
  const [first] = outcomes;
  if (!first) return undefined;
  const key = pickKey(first);
  return outcomes.every((o) => o && pickKey(o) === key) ? first : undefined;
};

/**
 * What a picker offers: every language some episode has, the ones the episodes
 * would get anyway first, then the most common.
 */
export function languageChoices({
  items,
  settings,
  picks,
  kind,
  nameOf,
  collator,
}: {
  items: BaseItemDto[];
  settings: Settings | null;
  picks: LanguagePicks;
  kind: TrackKind;
  nameOf: (language: string) => string;
  /** Puts the names in the order of the app's language. */
  collator: Intl.Collator;
}): LanguageChoices {
  const episodes = withFile(items);
  const options = new Map<string, LanguageOption>();
  const picksByEpisode = episodes.map((item) => {
    const found = new Map<string, LanguagePick>();
    for (const stream of streamsOf(item)) {
      if (stream.Type !== STREAM_TYPE[kind]) continue;
      const pick = pickOf(stream, kind);
      if (pick) found.set(pickKey(pick), pick);
    }
    for (const [key, pick] of found) {
      if (!options.has(key)) options.set(key, { key, pick, episodes: 0 });
    }
    return found;
  });

  // A "por" track answers a "pt-BR" pick too, so an episode counts for every
  // option its tracks would serve. Compared once per pair of languages, not
  // per episode: a long series has hundreds, each with dozens of tracks.
  const servedBy = new Map<string, LanguageOption[]>();
  for (const [key, { pick }] of options) {
    const served = [...options.values()].filter(
      (option) =>
        pick !== NO_SUBTITLES &&
        option.pick !== NO_SUBTITLES &&
        !!option.pick.forced === !!pick.forced &&
        langEq(option.pick.language, pick.language),
    );
    servedBy.set(key, served);
  }
  for (const found of picksByEpisode) {
    const served = new Set(
      [...found.keys()].flatMap((key) => servedBy.get(key) ?? []),
    );
    for (const option of served) option.episodes += 1;
  }

  const outcomes = episodes.map((item) =>
    outcomeOf(item, settings, { ...picks, [kind]: undefined }, kind),
  );
  const defaults = new Map<string, number>();
  for (const outcome of outcomes) {
    if (!outcome) continue;
    const key = pickKey(outcome);
    defaults.set(key, (defaults.get(key) ?? 0) + 1);
  }

  const names = new Map(
    [...options.values()].map(({ key, pick }) => [
      key,
      pick === NO_SUBTITLES ? "" : nameOf(pick.language),
    ]),
  );
  const inOrder = [...options.values()].sort(
    (a, b) =>
      (defaults.get(b.key) ?? 0) - (defaults.get(a.key) ?? 0) ||
      b.episodes - a.episodes ||
      collator.compare(names.get(a.key) ?? "", names.get(b.key) ?? ""),
  );
  // A forced track says little by itself: its row goes under the full one of
  // its language, and those without a full one last.
  const isForced = ({ pick }: LanguageOption) =>
    pick !== NO_SUBTITLES && !!pick.forced;
  const forced = new Map(
    inOrder.filter(isForced).map((option) => [option.key, option]),
  );
  const sorted = inOrder
    .filter((option) => !isForced(option))
    .flatMap((option) => {
      const own = forced.get(forcedKey(option.key));
      if (!own) return [option];
      forced.delete(own.key);
      return [option, own];
    })
    .concat([...forced.values()]);

  return {
    options:
      kind === "subtitle" && sorted.length > 0
        ? [
            {
              key: NO_SUBTITLES,
              pick: NO_SUBTITLES,
              episodes: episodes.length,
            },
            ...sorted,
          ]
        : sorted,
    total: episodes.length,
    byDefault: shared(outcomes),
  };
}

/** The episodes that lack the picked language, or undefined when none do. */
export function missingLanguage({
  items,
  settings,
  picks,
  kind,
}: {
  items: BaseItemDto[];
  settings: Settings | null;
  picks: LanguagePicks;
  kind: TrackKind;
}): MissingLanguage | undefined {
  const pick = picks[kind];
  if (!pick || pick === NO_SUBTITLES) return undefined;

  const missing = withFile(items)
    .map((item) => ({ item, got: outcomeOf(item, settings, picks, kind) }))
    .filter(
      ({ got }) =>
        !got ||
        got === NO_SUBTITLES ||
        !!got.forced !== !!pick.forced ||
        !langEq(got.language, pick.language),
    );
  if (missing.length === 0) return undefined;
  return {
    pick,
    items: missing.map(({ item }) => item),
    fallback: shared(missing.map(({ got }) => got)),
  };
}
