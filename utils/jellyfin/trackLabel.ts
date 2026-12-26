import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";

/**
 * `MediaStream` with the fields Jellyfin 12 added (jellyfin/jellyfin#12579,
 * #16829). The generated client predates them, and an older server simply does
 * not send them, so their absence is the version gate.
 */
export type Jellyfin12MediaStream = MediaStream & {
  /** The audio track in the item's original language. */
  IsOriginal?: boolean | null;
  /** `Language` as a display name, in the server's language. */
  LocalizedLanguage?: string | null;
  /** The word the server appends to `DisplayTitle` for an original track. */
  LocalizedOriginal?: string | null;
};

/** What the server writes when it has no translation of its own. */
const SERVER_ORIGINAL_FALLBACK = "Original";
const SERVER_DEFAULT_FALLBACK = "Default";
const SERVER_EXTERNAL_FALLBACK = "External";

/** Same separator the server joins `DisplayTitle` with, so a tag of ours reads like one of its own. */
const TAG_SEPARATOR = " - ";

/**
 * The stream's language for display: the server-resolved name on Jellyfin 12,
 * the raw ISO code before that.
 */
export const streamLanguageName = (
  stream: Jellyfin12MediaStream,
): string | undefined =>
  stream.LocalizedLanguage || stream.Language || undefined;

// toLowerCase, not toLocaleLowerCase: a Turkish device lowercases "I" to a
// dotless "ı", and "ORIGINAL" would stop matching "Original".
const mentions = (label: string, word: string | null | undefined): boolean =>
  !!word && label.toLowerCase().includes(word.toLowerCase());

/** ISO 639 codes the server leaves out of `DisplayTitle`: uncoded, multiple, undetermined, none. */
export const UNSHOWN_LANGUAGE_CODES = new Set(["mis", "mul", "und", "zxx"]);

/** The server's `AudioCodec.GetFriendlyName`, the same from Jellyfin 10.11 to 12.4. */
const FRIENDLY_CODEC_NAMES: Record<string, string> = {
  ac3: "Dolby Digital",
  eac3: "Dolby Digital+",
  dca: "DTS",
};

const firstToUpper = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

const isWordCharacter = (character: string | undefined): boolean =>
  !!character && /^[\p{L}\p{N}]$/u.test(character);

/** The word at `index` in `label`, not the middle of a longer one ("eng" is not in "Engine"). */
const isWholeWordAt = (label: string, index: number, length: number) =>
  !isWordCharacter(label.charAt(index - 1)) &&
  !isWordCharacter(label.charAt(index + length));

const startsWithWord = (label: string, word: string): boolean =>
  label.toLowerCase().startsWith(word.toLowerCase()) &&
  isWholeWordAt(label, 0, word.length);

/**
 * The attributes the server writes after the language, rebuilt with its own
 * rules: each one only when the title does not already contain it.
 */
const attributesAfterLanguage = (
  stream: Jellyfin12MediaStream,
  title: string,
): string => {
  const { Profile: profile, Codec: codec, ChannelLayout: layout } = stream;
  const format =
    profile && profile.toLowerCase() !== "lc"
      ? profile
      : codec
        ? (FRIENDLY_CODEC_NAMES[codec.toLowerCase()] ?? codec.toUpperCase())
        : undefined;
  const channels = layout
    ? firstToUpper(layout)
    : stream.Channels != null
      ? `${stream.Channels} ch`
      : undefined;
  return [
    format,
    channels,
    stream.IsDefault
      ? stream.LocalizedDefault || SERVER_DEFAULT_FALLBACK
      : undefined,
    stream.IsExternal
      ? stream.LocalizedExternal || SERVER_EXTERNAL_FALLBACK
      : undefined,
    stream.IsOriginal
      ? stream.LocalizedOriginal || SERVER_ORIGINAL_FALLBACK
      : undefined,
  ]
    .filter((tag): tag is string => !!tag && !mentions(title, tag))
    .join(TAG_SEPARATOR);
};

/**
 * The `DisplayTitle` the server would write for an audio track it did not
 * list, by its rules: the title, the language, then the attributes.
 */
export const fullAudioTitle = (
  stream: Jellyfin12MediaStream,
): string | undefined => {
  const title = stream.Title ?? "";
  const language = mentions(title, stream.Language) ? "" : stream.Language;
  return (
    [title, language, attributesAfterLanguage(stream, title)]
      .filter(Boolean)
      .join(TAG_SEPARATOR) || undefined
  );
};

/**
 * Whether the server listed the language among the attributes. It leaves it
 * out when the title contains its name, and then the attributes are exactly
 * the rebuilt ones. Jellyfin 12 sends the name it put first. Before 12 only
 * the code is known ("fra" for "French"), so the language is the one tag that
 * stands in front of the rebuilt attributes. `undefined` when the attributes
 * match none of these shapes.
 */
const languageIsListed = (
  stream: Jellyfin12MediaStream,
  title: string,
  attributes: string,
): boolean | undefined => {
  const after = attributesAfterLanguage(stream, title);
  if (attributes === after) return false;
  if (stream.LocalizedLanguage) {
    const name = firstToUpper(stream.LocalizedLanguage);
    const leads =
      attributes === name || attributes.startsWith(`${name}${TAG_SEPARATOR}`);
    return leads ? true : undefined;
  }
  const suffix = after ? `${TAG_SEPARATOR}${after}` : "";
  if (!attributes.endsWith(suffix)) return undefined;
  const language = attributes.slice(0, attributes.length - suffix.length);
  return language && !language.includes(TAG_SEPARATOR) ? true : undefined;
};

/**
 * `DisplayTitle` of an audio stream, with its language first.
 *
 * The server writes the track title first and appends the attributes the
 * title does not already contain. Releases often use the file name as the
 * title, which fills the native iOS menu before the language appears. So the
 * attributes move in front of the title. When the title holds the language,
 * the language goes first on Jellyfin 12, which sends its name; otherwise the
 * server's label stays, since the title is then where the language shows. A
 * `DisplayTitle` in any other shape stays as it is too, because cutting a
 * string of unknown structure can split it anywhere.
 */
export const audioDisplayTitle = (
  stream: Jellyfin12MediaStream,
): string | undefined => {
  const { DisplayTitle: displayTitle, Title: title } = stream;
  if (!displayTitle) return undefined;
  if (!title || !displayTitle.startsWith(title)) return displayTitle;

  const rest = displayTitle.slice(title.length);
  if (rest && !rest.startsWith(TAG_SEPARATOR)) return displayTitle;

  const attributes = rest.slice(TAG_SEPARATOR.length);
  const label = attributes ? `${attributes}${TAG_SEPARATOR}${title}` : title;

  const showsLanguage =
    !!streamLanguageName(stream) &&
    !UNSHOWN_LANGUAGE_CODES.has(stream.Language?.toLowerCase() ?? "");
  if (!showsLanguage) return label;

  const listed = languageIsListed(stream, title, attributes);
  if (listed) return label;
  // The title holds the language. Before Jellyfin 12 its name is unknown, and
  // a title such as "English" already leads the server's label: moving the
  // title to the end would hide the language, prefixing it would repeat it.
  const name = stream.LocalizedLanguage;
  if (listed === undefined || !name || startsWithWord(title, name)) {
    return displayTitle;
  }
  return `${firstToUpper(name)}${TAG_SEPARATOR}${label}`;
};

/**
 * Marks the original-language audio track in a picker label.
 *
 * Jellyfin 12 already appends the word to `DisplayTitle`, in the server's
 * language, and skips it when the track's own title contains it. The check
 * below is the same substring test, against every spelling that can be in the
 * label, so a track is never tagged twice.
 */
export const tagOriginalAudioTrack = (
  label: string,
  stream: Jellyfin12MediaStream,
  originalLabel: string,
): string => {
  // An empty tag (a catalogue with a blank entry) would leave a bare separator.
  if (stream.IsOriginal !== true || !originalLabel) return label;

  const alreadyTagged = [
    originalLabel,
    stream.LocalizedOriginal,
    SERVER_ORIGINAL_FALLBACK,
  ].some((word) => mentions(label, word));
  if (alreadyTagged) return label;

  return label ? `${label}${TAG_SEPARATOR}${originalLabel}` : originalLabel;
};

/** The words a track row's detail line can carry, in the app's language. */
export interface TrackTags {
  forced: string;
  default: string;
  external: string;
}

/** Joins the parts of a detail line. */
const DETAIL_SEPARATOR = " · ";

/** ffmpeg's subtitle codec names, as people know the formats. Others are shown upper-cased. */
const SUBTITLE_FORMAT_NAMES: Record<string, string> = {
  subrip: "SRT",
  pgssub: "PGS",
  hdmv_pgs_subtitle: "PGS",
  dvd_subtitle: "VOBSUB",
  dvdsub: "VOBSUB",
  webvtt: "VTT",
};

const upperCodec = (stream: MediaStream): string | undefined =>
  stream.Codec ? stream.Codec.toUpperCase() : undefined;

// DTS's profile tells the variant ("DTS-HD MA"), the codec alone says "DTS" for all of them.
const audioCodecName = (stream: MediaStream): string | undefined =>
  stream.Codec?.toLowerCase() === "dts" && stream.Profile
    ? stream.Profile
    : upperCodec(stream);

// ffmpeg writes "5.1(side)" or "stereo"; the variant in parentheses means nothing to a viewer.
const channelsName = (stream: MediaStream): string | undefined => {
  const layout = stream.ChannelLayout?.replace(/\(.*\)$/, "").trim();
  if (layout) return layout.charAt(0).toUpperCase() + layout.slice(1);
  return stream.Channels ? `${stream.Channels} ch` : undefined;
};

/**
 * A track's row in the player menus: the language the server resolved (Jellyfin 12), else the server's own title,
 * else the raw language code, else the index. Only a language label gets a detail line, since the server's title
 * already names the format and the flags.
 */
export const trackMenuText = (
  stream: Jellyfin12MediaStream,
  tags: TrackTags,
): { label: string; detail?: string } => {
  const language = stream.LocalizedLanguage;
  if (!language) {
    return {
      label: stream.DisplayTitle || stream.Language || `#${stream.Index}`,
    };
  }

  const title =
    stream.Title && stream.Title.toLowerCase() !== language.toLowerCase()
      ? stream.Title
      : undefined;
  const parts =
    stream.Type === "Subtitle"
      ? [
          title,
          stream.Codec
            ? (SUBTITLE_FORMAT_NAMES[stream.Codec.toLowerCase()] ??
              upperCodec(stream))
            : undefined,
          stream.IsForced ? tags.forced : undefined,
          stream.IsDefault ? tags.default : undefined,
          stream.IsExternal ? tags.external : undefined,
        ]
      : [title, audioCodecName(stream), channelsName(stream)];
  const detail = parts.filter(Boolean).join(DETAIL_SEPARATOR);
  return detail ? { label: language, detail } : { label: language };
};
