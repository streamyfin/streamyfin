/**
 * Subtitle utilities: resolve a Jellyfin subtitle stream to the right track in
 * the *player's real track list* by identity — never by positional counting.
 *
 * Why: Jellyfin renumbers MediaStreams (externals first); the player enumerates
 * embedded-from-container first and externals (`sub-add`) last; and a library that
 * hides embedded subs drops them from MediaStreams while the player still demuxes
 * them from the file. Positional Index→id mapping therefore mis-selects (e.g.
 * picking Spanish shows English). See {@link resolveSubtitleTrack}.
 *
 * Image-based subtitles (PGS, VOBSUB) during transcoding are burned into the video
 * and absent from the player's track list.
 */

import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
  SubtitleDeliveryMethod,
} from "@jellyfin/sdk/lib/generated-client";
import { PLAYER_AUDIO_INDEX_BASE } from "@/constants/Playback";
import {
  fullAudioTitle,
  UNSHOWN_LANGUAGE_CODES,
} from "@/utils/jellyfin/trackLabel";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";

// "External" is the value of SubtitleDeliveryMethod.External. Compared as a typed
// literal so this util needs no *runtime* import of the SDK barrel — which pulls in
// the axios-dependent `/api` modules and breaks unit tests under `bun test`.
const EXTERNAL_DELIVERY = "External" as SubtitleDeliveryMethod;
const ENCODE_DELIVERY = "Encode" as SubtitleDeliveryMethod;
// "Hls" is the value of SubtitleDeliveryMethod.Hls: the caption is a rendition
// inside the stream, not a file the player side-loads.
const HLS_DELIVERY = "Hls" as SubtitleDeliveryMethod;

/**
 * The subtitle in effect for a pick: off when the source being played does not
 * list the server stream picked, as a forced original leaves out what it cannot
 * draw. It is what a menu marks and a report names. The pick itself stays the
 * player's, for the same item at another quality and for the next one.
 */
export const listedSubtitleIndex = (
  streams: MediaStream[] | null | undefined,
  index: number,
): number => {
  // Off and a client-side sidecar have no server stream to look for.
  if (index < 0 || !streams) return index;
  return streams.some((s) => s.Type === "Subtitle" && s.Index === index)
    ? index
    : SUBTITLES_OFF;
};

/**
 * The source to carry `item`'s pick from: the one played or, when that one does
 * not list the pick, the item's own version of it, which does.
 */
export const sourceListingSubtitle = (
  item: BaseItemDto | null | undefined,
  played: MediaSourceInfo | null | undefined,
  index: number | undefined,
): MediaSourceInfo | undefined => {
  if (!played) return undefined;
  if (
    index === undefined ||
    listedSubtitleIndex(played.MediaStreams, index) === index
  ) {
    return played;
  }
  return item?.MediaSources?.find((s) => s.Id === played.Id) ?? played;
};

/** Check if subtitle is image-based (PGS, VOBSUB, etc.) */
export const isImageBasedSubtitle = (sub: MediaStream): boolean =>
  sub.IsTextSubtitleStream === false;

/**
 * Burned into the video by the server (`DeliveryMethod === Encode`, e.g. image
 * subs while transcoding, or sidecar formats no profile can deliver). Never a
 * selectable player track — switching to/away requires a stream refresh.
 */
export const isBurnedInSubtitle = (sub: MediaStream): boolean =>
  sub.DeliveryMethod === ENCODE_DELIVERY;

/**
 * A Jellyfin subtitle stream is "external" when the server delivers it as a
 * sub-added sidecar — i.e. `DeliveryMethod === External` (or the `IsExternal`
 * flag before a device-specific delivery method is assigned).
 *
 * Deliberately NOT keyed on `DeliveryUrl`: an Hls-delivered sub also carries a
 * `DeliveryUrl` but lives inside the player's track list (not `sub-add`-ed), so
 * it must resolve through the embedded path. Keeping this in lockstep with the
 * load sites (which only `sub-add` `DeliveryMethod === External`) and with the
 * menu comparator below avoids a sub being sorted as embedded yet resolved as
 * external (→ `notFound`).
 */
export const isExternalSubtitle = (sub: MediaStream): boolean =>
  sub.DeliveryMethod === EXTERNAL_DELIVERY ||
  (sub.DeliveryMethod == null && sub.IsExternal === true);

/**
 * The exact URL/path an external sub is (or would be) loaded into the player
 * with. Single source of truth for BOTH the load site (`videoSource`
 * externalSubtitles) and identity matching (`getExpectedExternalUrl`) — the
 * filename match only works while the two stay byte-identical.
 *
 * Server contract (MediaInfoHelper.SetDeviceSpecificSubtitleInfo): DeliveryUrl
 * is server-relative (`/Videos/...`, may carry `?ApiKey=`) UNLESS
 * `IsExternalUrl` is set — then it is already an absolute URL and must not be
 * prefixed. Offline: DeliveryUrl holds the local file path. So does the
 * online subtitle prefetch after it has rewritten DeliveryUrl onto a cache
 * file — a local URI is returned as it is, since prefixing the server would
 * concatenate the two into a garbage host.
 */
export const getExternalSubtitleUrl = (
  sub: MediaStream,
  opts: { offline: boolean; basePath?: string | null },
): string | undefined => {
  if (!sub.DeliveryUrl) return undefined;
  if (sub.DeliveryUrl.startsWith("file://")) return sub.DeliveryUrl;
  if (opts.offline || sub.IsExternalUrl) return sub.DeliveryUrl;
  return opts.basePath ? `${opts.basePath}${sub.DeliveryUrl}` : undefined;
};

/**
 * Order subtitle MediaStreams for the selection menu exactly like jellyfin-web's
 * `itemHelper.sortTracks`: in-container tracks first then external, and within
 * each group forced first, then default, then `Index` ascending. Callers prepend
 * their own "None/Off" entry separately.
 *
 * The Jellyfin server inserts external (sidecar) streams at the FRONT of
 * `MediaStreams` (low indices), so raw Index order shows externals first — this
 * comparator flips that to match web (externals last). Uses the raw `IsExternal`
 * flag exactly like web's `sortTracks` (itemHelper.js): it is a property of the
 * FILE, so the menu order stays identical between direct play and transcode —
 * delivery-based grouping would reshuffle entries when the server re-delivers
 * extracted text subs as External and burns image subs (Encode). Ordering is
 * purely cosmetic; selection resolves by `Index` identity regardless.
 */
export const compareTracksForMenu = (a: MediaStream, b: MediaStream): number =>
  Number(a.IsExternal ?? false) - Number(b.IsExternal ?? false) ||
  Number(b.IsForced ?? false) - Number(a.IsForced ?? false) ||
  Number(b.IsDefault ?? false) - Number(a.IsDefault ?? false) ||
  // Missing Index sorts to the end (not 0, which would float it to the top and
  // collide with a real Index 0).
  (a.Index ?? Number.MAX_SAFE_INTEGER) - (b.Index ?? Number.MAX_SAFE_INTEGER);

/**
 * Identity of a subtitle track as reported by the *player's real track list*
 * (mpv `track-list`, or a Cast media-track list). Player-agnostic on purpose so
 * the same resolver can drive the mpv player today and the Chromecast backend later.
 */
export type PlayerSubtitleTrack = {
  /** Player-side id used to actually select the track (mpv `sid`, cast trackId). */
  id: number;
  /** True if loaded from a separate file (mpv `external`). */
  external?: boolean;
  /** For external tracks: the exact URL/path it was loaded from (mpv `external-filename`). */
  externalFilename?: string;
  language?: string;
  title?: string;
  codec?: string;
};

export type SubtitleSelection =
  | { kind: "select"; trackId: number }
  | { kind: "disable" }
  /** Target is server-burned (Encode) — only a stream refresh can show/hide it. */
  | { kind: "burnedIn" }
  | { kind: "notFound" };

/** Decode percent-encoding and strip a leading `file://` scheme for tolerant comparison. */
const normalizeUrl = (url: string): string => {
  let u = url;
  try {
    u = decodeURIComponent(u);
  } catch {
    // not decodable — compare raw
  }
  return u.replace(/^file:\/\//, "");
};

export const externalFilenameMatches = (
  trackFilename: string | undefined,
  expectedUrl: string | undefined,
): boolean => {
  if (!trackFilename || !expectedUrl) return false;
  const a = normalizeUrl(trackFilename);
  const b = normalizeUrl(expectedUrl);
  return a === b || a.endsWith(b) || b.endsWith(a);
};

const eq = (a?: string | null, b?: string | null): boolean =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * ISO 639-1 (2-letter) and ISO 639-2/T tags mapped to their ISO 639-2/B form,
 * so tags from different muxers/servers compare equal ("de"/"deu"/"ger" → "ger").
 * Jellyfin normalizes probe results to 639-2/B, but mkv `LanguageIETF` tags
 * ("en-US") and some muxers' 639-1 or /T tags leak through to mpv's `lang`.
 */
const LANG_CANONICAL: Record<string, string> = {
  // ISO 639-1 → 639-2/B
  aa: "aar",
  ab: "abk",
  ae: "ave",
  af: "afr",
  ak: "aka",
  am: "amh",
  an: "arg",
  ar: "ara",
  as: "asm",
  av: "ava",
  ay: "aym",
  az: "aze",
  ba: "bak",
  be: "bel",
  bg: "bul",
  bh: "bih",
  bi: "bis",
  bm: "bam",
  bn: "ben",
  bo: "tib",
  br: "bre",
  bs: "bos",
  ca: "cat",
  ce: "che",
  ch: "cha",
  co: "cos",
  cr: "cre",
  cs: "cze",
  cu: "chu",
  cv: "chv",
  cy: "wel",
  da: "dan",
  de: "ger",
  dv: "div",
  dz: "dzo",
  ee: "ewe",
  el: "gre",
  en: "eng",
  eo: "epo",
  es: "spa",
  et: "est",
  eu: "baq",
  fa: "per",
  ff: "ful",
  fi: "fin",
  fj: "fij",
  fo: "fao",
  fr: "fre",
  fy: "fry",
  ga: "gle",
  gd: "gla",
  gl: "glg",
  gn: "grn",
  gu: "guj",
  gv: "glv",
  ha: "hau",
  he: "heb",
  hi: "hin",
  ho: "hmo",
  hr: "hrv",
  ht: "hat",
  hu: "hun",
  hy: "arm",
  hz: "her",
  ia: "ina",
  id: "ind",
  ie: "ile",
  ig: "ibo",
  ii: "iii",
  ik: "ipk",
  io: "ido",
  is: "ice",
  it: "ita",
  iu: "iku",
  ja: "jpn",
  jv: "jav",
  ka: "geo",
  kg: "kon",
  ki: "kik",
  kj: "kua",
  kk: "kaz",
  kl: "kal",
  km: "khm",
  kn: "kan",
  ko: "kor",
  kr: "kau",
  ks: "kas",
  ku: "kur",
  kv: "kom",
  kw: "cor",
  ky: "kir",
  la: "lat",
  lb: "ltz",
  lg: "lug",
  li: "lim",
  ln: "lin",
  lo: "lao",
  lt: "lit",
  lu: "lub",
  lv: "lav",
  mg: "mlg",
  mh: "mah",
  mi: "mao",
  mk: "mac",
  ml: "mal",
  mn: "mon",
  mr: "mar",
  ms: "may",
  mt: "mlt",
  my: "bur",
  na: "nau",
  nb: "nob",
  nd: "nde",
  ne: "nep",
  ng: "ndo",
  nl: "dut",
  nn: "nno",
  no: "nor",
  nr: "nbl",
  nv: "nav",
  ny: "nya",
  oc: "oci",
  oj: "oji",
  om: "orm",
  or: "ori",
  os: "oss",
  pa: "pan",
  pi: "pli",
  pl: "pol",
  ps: "pus",
  pt: "por",
  qu: "que",
  rm: "roh",
  rn: "run",
  ro: "rum",
  ru: "rus",
  rw: "kin",
  sa: "san",
  sc: "srd",
  sd: "snd",
  se: "sme",
  sg: "sag",
  si: "sin",
  sk: "slo",
  sl: "slv",
  sm: "smo",
  sn: "sna",
  so: "som",
  sq: "alb",
  sr: "srp",
  ss: "ssw",
  st: "sot",
  su: "sun",
  sv: "swe",
  sw: "swa",
  ta: "tam",
  te: "tel",
  tg: "tgk",
  th: "tha",
  ti: "tir",
  tk: "tuk",
  tl: "tgl",
  tn: "tsn",
  to: "ton",
  tr: "tur",
  ts: "tso",
  tt: "tat",
  tw: "twi",
  ty: "tah",
  ug: "uig",
  uk: "ukr",
  ur: "urd",
  uz: "uzb",
  ve: "ven",
  vi: "vie",
  vo: "vol",
  wa: "wln",
  wo: "wol",
  xh: "xho",
  yi: "yid",
  yo: "yor",
  za: "zha",
  zh: "chi",
  zu: "zul",
  // ISO 639-2/T → /B (the 20 languages with two distinct 3-letter codes)
  bod: "tib",
  ces: "cze",
  cym: "wel",
  deu: "ger",
  ell: "gre",
  eus: "baq",
  fas: "per",
  fra: "fre",
  hye: "arm",
  isl: "ice",
  kat: "geo",
  mkd: "mac",
  mri: "mao",
  msa: "may",
  mya: "bur",
  nld: "dut",
  ron: "rum",
  slk: "slo",
  sqi: "alb",
  zho: "chi",
};

/**
 * Script a Chinese region implies when the tag does not name one. Chinese is the
 * one language whose variants are spelled by region about as often as by script
 * ("zh-TW" and "zh-Hant" label the same subtitle), so without this the two
 * spellings could never be told apart from "zh-CN" and "zh-Hans".
 */
const CHINESE_REGION_SCRIPT: Record<string, string> = {
  cn: "hans",
  sg: "hans",
  tw: "hant",
  hk: "hant",
  mo: "hant",
};

type LangTag = {
  language: string;
  script?: string;
  region?: string;
  variants: string[];
};

/**
 * Tags already read. A library has some dozens, and a long series compares
 * them for every track of hundreds of episodes.
 */
const parsedTags = new Map<string, LangTag>();

/**
 * Split a language tag into the parts that tell two tracks apart: the language
 * as 639-2/B, plus the script, region and variants when the tag names them
 * ("pt-BR", "zh-Hant", "sr-Latn-RS", "ca-valencia", "de-CH-1901").
 * Extended-language subtags and extensions are dropped.
 */
const parseLangTag = (raw: string): LangTag => {
  const known = parsedTags.get(raw);
  if (known) return known;
  const tag = readLangTag(raw);
  parsedTags.set(raw, tag);
  return tag;
};

const readLangTag = (raw: string): LangTag => {
  const [primary, ...rest] = raw.trim().toLowerCase().split(/[-_]/);
  const language = LANG_CANONICAL[primary] ?? primary;
  let script: string | undefined;
  let region: string | undefined;
  const variants: string[] = [];
  for (const subtag of rest) {
    // A single character opens an extension or private-use section, where a
    // two-letter subtag is no longer a region ("en-x-us") and a longer one is
    // no longer a variant ("en-x-forced").
    if (subtag.length === 1) break;
    if (!script && !region && /^[a-z]{4}$/.test(subtag)) {
      script = subtag;
    } else if (!region && /^([a-z]{2}|\d{3})$/.test(subtag)) {
      region = subtag;
    } else if (
      // Five to eight characters, or four when the first is a digit ("1901"),
      // which is what keeps a variant apart from a script.
      /^([a-z0-9]{5,8}|\d[a-z0-9]{3})$/.test(subtag) &&
      !variants.includes(subtag)
    ) {
      variants.push(subtag);
    }
  }
  if (!script && region && language === "chi") {
    script = CHINESE_REGION_SCRIPT[region];
  }
  return { language, script, region, variants };
};

/** A subtag one side leaves out is open, so it agrees with anything. */
const subtagAgrees = (a?: string, b?: string): boolean => !a || !b || a === b;

/**
 * Variants agree when one side names nothing the other lacks. Naming none is
 * the open case again, and "sl-rozaj" covers the narrower "sl-rozaj-biske".
 */
const variantsAgree = (a: string[], b: string[]): boolean =>
  a.every((v) => b.includes(v)) || b.every((v) => a.includes(v));

/**
 * How closely two language tags agree: 0 when they are different languages or
 * name different variants of one, otherwise higher the more of script, region
 * and variants they have in common. Leaving a subtag out on both sides counts
 * as common, so a bare "por" is closer to another "por" than to "pt-BR".
 */
const langAffinity = (a?: string | null, b?: string | null): number => {
  if (!a || !b) return 0;
  const x = parseLangTag(a);
  const y = parseLangTag(b);
  if (x.language !== y.language) return 0;
  if (!subtagAgrees(x.script, y.script)) return 0;
  if (!subtagAgrees(x.region, y.region)) return 0;
  if (!variantsAgree(x.variants, y.variants)) return 0;
  return (
    1 +
    Number(x.script === y.script) +
    Number(x.region === y.region) +
    // One list is inside the other by now, so equal length is the same list.
    Number(x.variants.length === y.variants.length)
  );
};

/**
 * Language-tag comparison across ISO 639-1 / 639-2 B/T / IETF variants.
 *
 * Exported because track *selection* needs the same comparison as track
 * *identity*: the user's stored preference comes from Jellyfin's CultureDto,
 * which carries .NET-style 639-2/T codes ("deu", "fra"), while MediaStreams are
 * tagged 639-2/B ("ger", "fre"). Anything comparing those two by string
 * equality — or by truncating to two letters — silently never matches.
 *
 * Script, region and variant subtags count: "pt-BR" is not "pt-PT", "zh-Hans"
 * is not "zh-Hant" and "de-1901" is not "de-1996". A tag that leaves them out
 * matches every variant of its language,
 * which it has to: the server reports the legacy 639-2 tag ("por") for a track
 * mpv reads as "pt-BR" from the same file. That makes this a compatibility
 * check rather than an equivalence, so anything choosing between several
 * matches goes through {@link closestLanguageMatches}.
 */
export const langEq = (a?: string | null, b?: string | null): boolean =>
  langAffinity(a, b) > 0;

/**
 * One spelling per language tag, for counting tracks by language: "de", "deu"
 * and "ger" are the same one, "pt-BR" and "por" are not. It reads as a tag
 * itself, so {@link langEq} takes it.
 */
export const languageKey = (tag: string): string => {
  const { language, script, region, variants } = parseLangTag(tag);
  return [language, script, region, ...variants].filter(Boolean).join("-");
};

/**
 * The entries of `items` whose language agrees best with `lang`, in their
 * original order; empty when none match.
 *
 * {@link langEq} alone accepts both a bare "por" track and a "pt-BR" one for a
 * "pt-BR" pick, and taking the first of those lands on whichever the file lists
 * first. Narrowing to the closest tag keeps the pick on the variant asked for.
 */
export const closestLanguageMatches = <T>(
  items: T[],
  lang: string | null | undefined,
  languageOf: (item: T) => string | null | undefined,
): T[] => {
  let best = 0;
  let closest: T[] = [];
  for (const item of items) {
    const affinity = langAffinity(languageOf(item), lang);
    if (affinity === 0 || affinity < best) continue;
    if (affinity > best) {
      best = affinity;
      closest = [];
    }
    closest.push(item);
  }
  return closest;
};

/** A player's codec name for an image track: ffmpeg's in mpv, a MIME type in ExoPlayer. */
const isImageTrackCodec = (codec: string): boolean =>
  /pgs|vobsub|dvbsub|dvd_sub|dvb_sub|xsub/i.test(codec);

/**
 * A text track's format, by the server's codec name or either player's. A codec not named here
 * stays itself, so that one the server does not know is not taken for closed captions.
 */
const textFormat = (codec: string | null | undefined): string => {
  const name = codec?.toLowerCase() ?? "";
  if (/subrip|^srt$/.test(name)) return "subrip";
  if (/ssa|^ass$/.test(name)) return "ass";
  return name.includes("vtt") ? "webvtt" : name;
};

/** Match an embedded player track to a Jellyfin stream by language/title (codec-agnostic). */
const embeddedIdentityMatches = (
  track: PlayerSubtitleTrack,
  stream: MediaStream,
): boolean => {
  if (langEq(track.language, stream.Language)) {
    // When both carry a title it must agree; otherwise language alone is enough.
    if (track.title && stream.Title) return eq(track.title, stream.Title);
    return true;
  }
  // No language on one side — fall back to a title match.
  if (!track.language || !stream.Language) return eq(track.title, stream.Title);
  return false;
};

/**
 * The player tracks that could be `stream`, narrowed to the ones whose language
 * tag is closest to it. A track matched on title alone has no tag to compare
 * and stays in.
 */
const embeddedIdentityTracks = (
  tracks: PlayerSubtitleTrack[],
  stream: MediaStream,
): PlayerSubtitleTrack[] => {
  const matches = tracks.filter((t) => embeddedIdentityMatches(t, stream));
  const affinities = matches.map((t) =>
    langAffinity(t.language, stream.Language),
  );
  const best = Math.max(0, ...affinities);
  return matches.filter(
    (_, i) => affinities[i] === 0 || affinities[i] === best,
  );
};

/**
 * Resolve the player track id for a given Jellyfin subtitle index by matching
 * against the player's REAL track list (identity), never by positional counting.
 *
 * Why identity, not position: Jellyfin renumbers `MediaStreams` (externals first)
 * while the player enumerates embedded-from-container first and externals
 * (`sub-add`) last; and when a library hides embedded subs they vanish from
 * `MediaStreams` but still physically exist in the file the player demuxes.
 * Positional Index→id mapping therefore mis-selects (e.g. picking Spanish shows
 * English — issues #954/#1690/#618/#1467/#976/#1451).
 *
 * Strategy:
 *  - disabled (-1/undefined) → `disable`
 *  - external Jellyfin sub → match the player track by `externalFilename`
 *    (exact identity, immune to hidden-embedded shifts); fall back to the
 *    ordinal among *loadable* externals (Swiftfin: externals are the list tail).
 *  - embedded Jellyfin sub → match by language/title among non-external tracks;
 *    fall back to the embedded ordinal (container order aligns on both sides).
 *
 * Player-agnostic: pass any player's track list + a URL builder, so the mpv
 * player and (later) the Chromecast backend share one source of truth.
 */
export const resolveSubtitleTrack = (params: {
  subtitleStreams: MediaStream[] | undefined;
  jellyfinSubtitleIndex: number | undefined;
  playerTracks: PlayerSubtitleTrack[];
  /** Build the exact URL/path an external Jellyfin sub was loaded into the player with. */
  getExpectedExternalUrl?: (sub: MediaStream) => string | undefined;
  /** The player gets an HLS transcode (`TranscodingUrl`), not the file itself. */
  isTranscoding: boolean;
}): SubtitleSelection => {
  const {
    jellyfinSubtitleIndex,
    playerTracks,
    getExpectedExternalUrl,
    isTranscoding,
  } = params;
  const subtitleStreams = params.subtitleStreams ?? [];

  if (jellyfinSubtitleIndex === undefined || jellyfinSubtitleIndex === -1) {
    return { kind: "disable" };
  }

  const target = subtitleStreams.find((s) => s.Index === jellyfinSubtitleIndex);
  if (!target) return { kind: "notFound" };

  // Server-burned subs are pixels, not tracks — signal the caller to refresh
  // the stream instead of hunting for a track that cannot exist.
  if (isBurnedInSubtitle(target)) return { kind: "burnedIn" };

  // An HLS rendition can appear as external without a DeliveryUrl.
  // Keep title-only matches in contention and let the embedded path
  // resolve ties when the full track list is ambiguous.
  if (target.DeliveryMethod === HLS_DELIVERY) {
    // Only exclude external tracks identified as separately loaded files.
    const sidecarUrls = getExpectedExternalUrl
      ? subtitleStreams.filter(isExternalSubtitle).map(getExpectedExternalUrl)
      : [];
    const candidates = playerTracks.filter(
      (track) =>
        !track.external ||
        !sidecarUrls.some((url) =>
          externalFilenameMatches(track.externalFilename, url),
        ),
    );
    const matches = embeddedIdentityTracks(candidates, target);
    if (matches.length === 1) {
      return { kind: "select", trackId: matches[0].id };
    }
  }

  if (isExternalSubtitle(target)) {
    const playerExternals = playerTracks.filter((t) => t.external === true);

    // 1) Exact identity by external filename — robust against hidden-embedded offset.
    const expectedUrl = getExpectedExternalUrl?.(target);
    const byName = playerExternals.find((t) =>
      externalFilenameMatches(t.externalFilename, expectedUrl),
    );
    if (byName) return { kind: "select", trackId: byName.id };

    // 2) Fallback: externals are appended in MediaStreams order → ordinal among
    //    *loadable* externals (those actually added to the player) stays in lockstep
    //    with the player's external list, skipping ones with no DeliveryUrl (#1763).
    const externalStreams = subtitleStreams.filter(isExternalSubtitle);
    const loadableExternals = getExpectedExternalUrl
      ? externalStreams.filter((s) => getExpectedExternalUrl(s))
      : externalStreams;
    const ordinal = loadableExternals.findIndex(
      (s) => s.Index === jellyfinSubtitleIndex,
    );
    if (ordinal >= 0 && ordinal < playerExternals.length) {
      return { kind: "select", trackId: playerExternals[ordinal].id };
    }
    return { kind: "notFound" };
  }

  // Embedded / in-container subtitle. While transcoding, burned-in (Encode)
  // streams are excluded: they are baked into the video and never appear in the
  // player's track list, so counting them would shift every ordinal below. In
  // direct play the player demuxes the whole file, those streams included, but
  // never a burned-in sidecar (.sup next to the video): it is not in the file.
  let embeddedStreams = subtitleStreams.filter(
    (s) =>
      !isExternalSubtitle(s) &&
      !(isBurnedInSubtitle(s) && (isTranscoding || s.IsExternal === true)),
  );
  let playerEmbedded = playerTracks.filter((t) => t.external !== true);

  // Text and image tracks are counted apart: a library that hides embedded
  // image subtitles drops them from MediaStreams, not from the file. Only when
  // the player names every codec, or the two sides would not count the same.
  if (playerEmbedded.every((t) => t.codec)) {
    const image = isImageBasedSubtitle(target);
    embeddedStreams = embeddedStreams.filter(
      (s) => isImageBasedSubtitle(s) === image,
    );
    playerEmbedded = playerEmbedded.filter(
      (t) => isImageTrackCodec(t.codec ?? "") === image,
    );

    // So is each text format of the file: MediaStreams can miss a track, or not
    // know its codec (ffmpeg has none for S_TEXT/WEBVTT, which ExoPlayer reads).
    // Not in a transcode, whose tracks have its format, nor for a format the
    // player does not list.
    const format = textFormat(target.Codec);
    const sameFormat = playerEmbedded.filter(
      (t) => textFormat(t.codec) === format,
    );
    if (!image && !isTranscoding && sameFormat.length > 0) {
      playerEmbedded = sameFormat;
      embeddedStreams = embeddedStreams.filter(
        (s) => textFormat(s.Codec) === format,
      );
    }
  }

  // 1) Identity by language/title (unique match wins).
  const identityMatches = embeddedIdentityTracks(playerEmbedded, target);
  if (identityMatches.length === 1) {
    return { kind: "select", trackId: identityMatches[0].id };
  }

  // 2) Multiple same-identity tracks: ordinal within the same-identity GROUP —
  //    the k-th matching stream corresponds to the k-th matching player track
  //    (container order is preserved on both sides, filter preserves order).
  //    The group ordinal, not the global one: with [jpn, eng, eng] the first
  //    eng is global position 1 but group position 0.
  //    The group is every stream competing for one of these tracks, judged the
  //    same way as the target: a "por" stream whose own closest track is a
  //    "por" one does not count towards the ordinal of the "pt-BR" tracks.
  if (identityMatches.length > 1) {
    const groupStreams = embeddedStreams.filter((s) =>
      embeddedIdentityTracks(playerEmbedded, s).some((t) =>
        identityMatches.includes(t),
      ),
    );
    const groupOrdinal = groupStreams.findIndex(
      (s) => s.Index === jellyfinSubtitleIndex,
    );
    if (groupOrdinal >= 0) {
      const idx = Math.min(groupOrdinal, identityMatches.length - 1);
      return { kind: "select", trackId: identityMatches[idx].id };
    }
  }

  // 3) Fallback: embedded order is container order on both sides → ordinal.
  const ordinal = embeddedStreams.findIndex(
    (s) => s.Index === jellyfinSubtitleIndex,
  );
  if (ordinal >= 0 && ordinal < playerEmbedded.length) {
    return { kind: "select", trackId: playerEmbedded[ordinal].id };
  }
  return { kind: "notFound" };
};

/**
 * A subtitle track as reported by a concrete player's track-list API
 * (mpv `getSubtitleTracks`, or a Cast track list). `lang` mirrors mpv's field name.
 */
export type PlayerSubtitleTrackRaw = {
  id: number;
  lang?: string;
  title?: string;
  codec?: string;
  external?: boolean;
  externalFilename?: string;
};

/**
 * Minimal player surface needed to select a subtitle. Satisfied structurally by
 * the mpv player ref and (later) implementable by the Chromecast backend.
 */
export interface SubtitleSelectablePlayer {
  getSubtitleTracks: () => Promise<PlayerSubtitleTrackRaw[] | null | undefined>;
  setSubtitleTrack: (trackId: number) => unknown;
  disableSubtitles: () => unknown;
}

/**
 * Read the player's real track list, resolve the Jellyfin subtitle index by
 * identity ({@link resolveSubtitleTrack}) and apply the result. Single entry point
 * for both the mobile controls and the player screen, so selection stays
 * consistent everywhere. Returns the resolution for callers that want to react.
 */
export const applyMpvSubtitleSelection = async (
  player: SubtitleSelectablePlayer | null | undefined,
  params: {
    subtitleStreams: MediaStream[] | undefined;
    jellyfinSubtitleIndex: number;
    /** Build the exact URL/path an external sub was loaded into the player with. */
    getExpectedExternalUrl?: (sub: MediaStream) => string | undefined;
    /** The player gets an HLS transcode (`TranscodingUrl`), not the file itself. */
    isTranscoding: boolean;
    /** Awaited before a track the player has is shown: false leaves it off. */
    canShow?: (trackId: number) => Promise<boolean>;
  },
): Promise<SubtitleSelection> => {
  if (!player) return { kind: "notFound" };

  // Called fire-and-forget (`void applyMpvSubtitleSelection(...)`), so any native
  // rejection from getSubtitleTracks/setSubtitleTrack/disableSubtitles must be
  // swallowed here instead of escaping as an unhandled promise rejection.
  try {
    // Short-circuit the outcomes that don't need the player's track list, so
    // the common subtitles-off case skips a full native enumeration.
    if (params.jellyfinSubtitleIndex === -1) {
      await player.disableSubtitles();
      return { kind: "disable" };
    }
    const burnTarget = params.subtitleStreams?.find(
      (s) => s.Index === params.jellyfinSubtitleIndex,
    );
    if (burnTarget && isBurnedInSubtitle(burnTarget)) {
      return { kind: "burnedIn" };
    }

    const tracks = (await player.getSubtitleTracks()) ?? [];
    const selection = resolveSubtitleTrack({
      subtitleStreams: params.subtitleStreams,
      jellyfinSubtitleIndex: params.jellyfinSubtitleIndex,
      playerTracks: tracks.map((t) => ({
        id: t.id,
        external: t.external,
        externalFilename: t.externalFilename,
        language: t.lang,
        title: t.title,
        codec: t.codec,
      })),
      getExpectedExternalUrl: params.getExpectedExternalUrl,
      isTranscoding: params.isTranscoding,
    });

    if (selection.kind === "select") {
      if (params.canShow && !(await params.canShow(selection.trackId)))
        return { kind: "disable" };
      await player.setSubtitleTrack(selection.trackId);
    } else if (selection.kind === "disable") {
      await player.disableSubtitles();
    }
    // notFound → leave current selection (e.g. image subs burned in while transcoding)
    return selection;
  } catch {
    return { kind: "notFound" };
  }
};

/**
 * Calculate the MPV track ID for a given Jellyfin audio index.
 *
 * For direct play: Audio tracks map to their position in the file (1-based).
 * For transcoding: Only ONE audio track exists in the HLS stream (the selected one),
 * so we should return 1 or undefined to use the default track.
 *
 * MPV track IDs are 1-based.
 *
 * @param mediaSource - The media source containing audio streams
 * @param jellyfinAudioIndex - The Jellyfin server-side audio index
 * @param isTranscoding - Whether the stream is being transcoded
 * @returns MPV track ID (1-based), or undefined if not found, or for an
 *   external stream, which a direct stream never carries
 */
export const getMpvAudioId = (
  mediaSource: MediaSourceInfo | null | undefined,
  jellyfinAudioIndex: number | undefined,
  isTranscoding: boolean,
): number | undefined => {
  if (jellyfinAudioIndex === undefined) {
    return undefined;
  }

  // When transcoding, Jellyfin only includes the selected audio track in the HLS stream.
  // So there's only 1 audio track - no need to specify an ID.
  if (isTranscoding) {
    return undefined;
  }

  // mpv numbers only the file's own tracks; no player loads an external
  // audio file, which Jellyfin lists ahead of them.
  const allAudio =
    mediaSource?.MediaStreams?.filter(
      (s) => s.Type === "Audio" && !s.IsExternal,
    ) || [];

  // Find position in audio list (1-based for MPV)
  const position = allAudio.findIndex((a) => a.Index === jellyfinAudioIndex);
  return position >= 0 ? position + 1 : undefined;
};

/**
 * How to switch to a Jellyfin audio stream while one plays: set mpv's own
 * track when the stream carries it, or reload the stream when it does not. A
 * transcoded stream carries only the track the server encoded, and a direct
 * stream never carries an external audio file; the server muxes either in.
 */
export const resolveAudioSwitch = (
  mediaSource: MediaSourceInfo | null | undefined,
  jellyfinAudioIndex: number,
): { reload: true } | { reload: false; mpvId: number } => {
  const mpvId = getMpvAudioId(
    mediaSource,
    jellyfinAudioIndex,
    Boolean(mediaSource?.TranscodingUrl),
  );
  return mpvId === undefined ? { reload: true } : { reload: false, mpvId };
};

/** The fields of a player audio track the menus can use. */
export interface PlayerAudioTrack {
  title?: string;
  lang?: string;
  codec?: string;
  channels?: number;
}

interface StreamTrackPair {
  /** Position of the stream among the listed ones. */
  k: number;
  /** Position of the track in the player's list. */
  i: number;
  affinity: number;
}

/**
 * Closest tag first; a stream's own position breaks a tie. The sort is
 * stable, so pairs still equal keep the stream-then-track order they were
 * built in.
 */
const byClosestPair = (a: StreamTrackPair, b: StreamTrackPair) =>
  b.affinity - a.affinity || Number(b.i === b.k) - Number(a.i === a.k);

/** Player position -> the listed stream it carries. */
const placeListedStreams = (
  listed: MediaStream[],
  playerTracks: PlayerAudioTrack[],
): Map<number, MediaStream> => {
  const streamAt = new Map<number, MediaStream>();
  const placed = new Set<number>();
  const claim = (k: number, position: number | undefined) => {
    if (placed.has(k) || position === undefined) return;
    if (listed[k].Index === undefined || streamAt.has(position)) return;
    streamAt.set(position, listed[k]);
    placed.add(k);
  };
  // Every stream/track pair that agrees on language, closest first, so an
  // exact "pt-BR" wins its track over a bare "pt". A stream's own position
  // breaks a tie, so two streams of one language keep their order over an
  // untagged track.
  const pairs = listed
    .flatMap((stream, k) =>
      playerTracks.map((track, i) => ({
        k,
        i,
        affinity: langAffinity(track.lang, stream.Language),
      })),
    )
    .filter((pair) => pair.affinity > 0)
    .sort(byClosestPair);
  for (const pair of pairs) claim(pair.k, pair.i);
  listed.forEach((stream, k) => {
    claim(k, fallbackPosition(stream, k, playerTracks, streamAt));
  });
  return streamAt;
};

/**
 * Where a listed stream no tag matched goes: its own position, or the first
 * free one when that is taken. A stream with a language goes to a free
 * untagged track before one that names another language; "und" and the like
 * name none.
 */
const fallbackPosition = (
  stream: MediaStream,
  k: number,
  playerTracks: PlayerAudioTrack[],
  streamAt: Map<number, MediaStream>,
): number => {
  const isFree = (i: number) => !streamAt.has(i);
  const own = isFree(k) ? k : playerTracks.findIndex((_, i) => isFree(i));
  const language = stream.Language?.toLowerCase();
  if (!language || UNSHOWN_LANGUAGE_CODES.has(language)) return own;
  if (!playerTracks[own].lang) return own;
  const untagged = playerTracks.findIndex((t, i) => !t.lang && isFree(i));
  return untagged === -1 ? own : untagged;
};

/** The labels of a merged row. What the track says of itself wins; the
 * server's guess for the stream placed on it fills what the track leaves
 * out, and is the whole description of an untagged track. The server's code
 * for the same language stays: the next episode is matched by it, and mpv can
 * read "fr" where the server says "fre". */
const describeTrack = (
  track: PlayerAudioTrack,
  stream: MediaStream | undefined,
): Pick<MediaStream, "Title" | "Language" | "DisplayTitle"> => {
  const untagged = !track.lang && !track.title;
  const sameLanguage = !track.lang || langEq(track.lang, stream?.Language);
  return {
    Title: untagged ? stream?.Title : track.title,
    Language: sameLanguage ? stream?.Language : track.lang,
    DisplayTitle: untagged ? stream?.DisplayTitle : track.title || track.lang,
  };
};

/** One row of the merged list: the player's track, under the listed
 * stream's index when one was placed on it. */
const mergedAudioStream = (
  track: PlayerAudioTrack,
  position: number,
  stream: MediaStream | undefined,
  defaultIndex: number | null | undefined,
): MediaStream => {
  const index = stream?.Index ?? PLAYER_AUDIO_INDEX_BASE + position;
  return {
    Type: "Audio",
    Index: index,
    ...describeTrack(track, stream),
    Codec: track.codec,
    Channels: track.channels,
    // The source keeps the server's default index: mark that row.
    IsDefault: defaultIndex == null ? position === 0 : index === defaultIndex,
  };
};

/** Rows with no label, or with one another row has too, get the full one. */
const withDistinctLabels = (audio: MediaStream[]): MediaStream[] =>
  audio.map((stream) => {
    const label = stream.DisplayTitle;
    const isClear =
      label && audio.filter((s) => s.DisplayTitle === label).length === 1;
    return isClear
      ? stream
      : { ...stream, DisplayTitle: fullAudioTitle(stream) };
  });

/**
 * Lists the audio tracks the player found when the server listed fewer.
 *
 * A server that describes a remote file from its name instead of probing it
 * (AIOStreams serving a debrid link) lists one audio stream for a release that
 * carries several. The menus are built from `MediaStreams` and reach mpv by
 * position (see {@link getMpvAudioId}), so every other track was unreachable.
 * On a direct stream the player reads the file itself, so its list is the
 * truth: the file's audio streams are rebuilt from it, in its order. Listed
 * streams keep their index so the current selection still matches a row: on
 * the player track of their language when the tags say which (such a server
 * lists "French" for a file whose first track is English, and a preference
 * that picked it should play French; "pt-BR" goes to a "pt-BR" track before a
 * bare "pt" one), by position otherwise. The other tracks
 * get an index from {@link PLAYER_AUDIO_INDEX_BASE} by position, the same
 * whatever the server lists, so a selection survives a stream re-negotiated
 * after the server gained a stream (a downloaded subtitle).
 *
 * Returns `mediaSource` itself when there is nothing to add, so callers can
 * tell a no-op by identity.
 */
export const withPlayerAudioTracks = (
  mediaSource: MediaSourceInfo,
  found: PlayerAudioTrack[],
): MediaSourceInfo => {
  // A blank tag (ExoPlayer reports "" for an untagged track) is no tag.
  const playerTracks = found.map((t) => ({
    ...t,
    lang: t.lang?.trim() || undefined,
  }));
  const streams = mediaSource.MediaStreams ?? [];
  const isFileAudio = (s: MediaStream) => s.Type === "Audio" && !s.IsExternal;
  const listed = streams.filter(isFileAudio);
  // A transcode carries only the track the server encoded.
  if (mediaSource.TranscodingUrl || playerTracks.length <= listed.length) {
    return mediaSource;
  }

  const streamAt = placeListedStreams(listed, playerTracks);
  // A default that names no merged row (an external stream) leaves the
  // first track the default.
  const placedDefault = [...streamAt.values()].some(
    (s) => s.Index === mediaSource.DefaultAudioStreamIndex,
  );
  const audio = playerTracks.map((track, position) =>
    mergedAudioStream(
      track,
      position,
      streamAt.get(position),
      placedDefault ? mediaSource.DefaultAudioStreamIndex : undefined,
    ),
  );

  return {
    ...mediaSource,
    MediaStreams: [
      ...streams.filter((s) => !isFileAudio(s)),
      ...withDistinctLabels(audio),
    ],
  };
};

/**
 * The row that holds the track `index` names. An index from
 * {@link PLAYER_AUDIO_INDEX_BASE} up is the track's position in the file, so
 * once the server lists that track as well, its row carries the server's
 * index: a selection carried from an earlier list moves onto that row. Only a
 * list with a row for each of the player's `trackCount` tracks holds them in
 * the file's order (one {@link withPlayerAudioTracks} merged, or a server's
 * that names them all); any other list leaves `index` as is, and so does a
 * server's index, which falls before the first position.
 */
export const playerAudioRowIndex = (
  mediaSource: MediaSourceInfo | null | undefined,
  index: number,
  trackCount: number,
): number => {
  const audio =
    mediaSource?.MediaStreams?.filter(
      (s) => s.Type === "Audio" && !s.IsExternal,
    ) ?? [];
  if (audio.length !== trackCount) return index;
  return audio[index - PLAYER_AUDIO_INDEX_BASE]?.Index ?? index;
};

/**
 * True for a track only the player found (see {@link withPlayerAudioTracks}):
 * until the player lists the tracks of the stream, its language is unknown.
 */
export const isPlayerAudioIndex = (index: number | undefined): boolean =>
  index !== undefined && index >= PLAYER_AUDIO_INDEX_BASE;

/**
 * The audio index the server is told about: undefined for a track only the
 * player found (see {@link withPlayerAudioTracks}). The server resolves an
 * index it does not know against its own streams and silently plays one of
 * those instead, so it is asked for its default and the player puts mpv back
 * on the track. Any other index is the server's and goes through, listed or
 * not: a source's list can be shorter than the one the index came from.
 */
export const serverAudioIndex = (
  index: number | undefined,
): number | undefined => (isPlayerAudioIndex(index) ? undefined : index);

/**
 * True when switching to this subtitle forces the server to re-process the
 * stream, which cuts playback and reseeks.
 *
 * Mirrors the guards the player already applies, so callers that want to
 * avoid an interruption can filter on the same rule: the burned-in check in
 * {@link applyMpvSubtitleSelection}, the transcode + image-based check in
 * `direct-player`'s `handleSubtitleIndexChange`, and a sidecar the native
 * player's subtitle prefetch left out of the session, which has no URL and
 * comes back only through a renegotiation. Note that during direct play an
 * image-based track is a real player track and needs no restart at all.
 */
export const requiresStreamRestart = (
  sub: MediaStream,
  opts: { isTranscoding: boolean },
): boolean =>
  isBurnedInSubtitle(sub) ||
  (opts.isTranscoding && isImageBasedSubtitle(sub)) ||
  (sub.DeliveryMethod === EXTERNAL_DELIVERY && !sub.DeliveryUrl);

/**
 * What a subtitle track is, independently of its position in the stream list.
 *
 * Jellyfin renumbers `MediaStream.Index` per item, and the next-episode
 * carry-over (`rememberSubtitleSelections`) matches by language rather than by
 * index, so a track carried from one episode to the next can arrive under a
 * different number. Anything that has to recognise "the same track" across an
 * item change compares this instead of the index.
 */
export type AutoSubtitleTrackIdentity = {
  language: string | null;
  isForced: boolean;
};

export const subtitleTrackIdentity = (
  sub: MediaStream,
): AutoSubtitleTrackIdentity => ({
  language: sub.Language ?? null,
  isForced: sub.IsForced === true,
});

/** Identity of the subtitle stream carrying `index`, null when there is none. */
export const findSubtitleTrackIdentity = (
  subtitleStreams: MediaStream[],
  index: number,
): AutoSubtitleTrackIdentity | null => {
  const match = subtitleStreams.find((s) => s.Index === index);
  return match ? subtitleTrackIdentity(match) : null;
};

export const sameSubtitleTrack = (
  a: AutoSubtitleTrackIdentity | null,
  b: AutoSubtitleTrackIdentity | null,
): boolean => {
  if (!a || !b) return false;
  if (a.isForced !== b.isForced) return false;
  // Two tracks with no language at all are not assumed to be the same one:
  // that would let any unlabelled track pass for the carried-over pick.
  return langEq(a.language, b.language);
};

export type AutoSubtitlePick =
  | { index: number; track: AutoSubtitleTrackIdentity; reason: null }
  | { index: null; track: null; reason: "restart-required" | "none" };

/**
 * Choose the subtitle to switch on automatically when audio is muted.
 *
 * Preference order: the language the user asked for, then the language of the
 * audio actually playing (so the text matches what would be heard), then any
 * non-forced track, then a forced one. Forced tracks come last on purpose —
 * they only cover foreign-language inserts, which is useless with no sound.
 *
 * Pure and player-agnostic so the Chromecast backend can reuse it unchanged.
 */
export const pickAutoSubtitleTrack = (params: {
  subtitleStreams: MediaStream[];
  preferredLanguage?: string | null;
  audioLanguage?: string | null;
  isTranscoding: boolean;
  allowStreamRestart: boolean;
}): AutoSubtitlePick => {
  const candidates = params.subtitleStreams.filter(
    (s) => s.Type === "Subtitle" && typeof s.Index === "number",
  );
  if (candidates.length === 0)
    return { index: null, track: null, reason: "none" };

  const pool = params.allowStreamRestart
    ? candidates
    : candidates.filter(
        (s) =>
          !requiresStreamRestart(s, { isTranscoding: params.isTranscoding }),
      );
  if (pool.length === 0)
    return { index: null, track: null, reason: "restart-required" };

  const ordered = [...pool].sort(compareTracksForMenu);
  const unforced = ordered.filter((s) => !s.IsForced);
  const byLanguage = (lang: string | null | undefined) =>
    closestLanguageMatches(unforced, lang, (s) => s.Language)[0];

  const picked =
    byLanguage(params.preferredLanguage) ??
    byLanguage(params.audioLanguage) ??
    unforced[0] ??
    ordered[0];

  return {
    index: picked.Index as number,
    track: subtitleTrackIdentity(picked),
    reason: null,
  };
};
