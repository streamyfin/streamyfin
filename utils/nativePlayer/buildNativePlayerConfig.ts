import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import type { OrientationLock as OrientationLockType } from "expo-screen-orientation";
import i18next, { type TFunction } from "i18next";
import { Platform } from "react-native";
import { ON_SCREEN_PORTRAIT_HEIGHT_PX } from "@/constants/Images";
import { STREAM_AUTHORIZATION } from "@/constants/Jellyfin";
import { type Bitrate, MAX_ON_SCREEN_PEOPLE } from "@/constants/Playback";
import type {
  NativePlayerConfig,
  NativePlayerPerson,
  NativePlayerStrings,
  NativePlayerTrackMenuItem,
  NativePlayerTrackMenus,
  NativePlayerTrickplay,
} from "@/modules/mpv-player";
import {
  isCastAvailable,
  type OutputPickerStrings,
} from "@/modules/mpv-player/src/cast";
// The TV-safe wrapper, NOT expo-screen-orientation directly: the native
// module is absent from TV binaries and a top-level value import crashes on
// launch (the type-only import above is erased at build time).
import { OrientationLock } from "@/packages/expo-screen-orientation";
import type { DownloadedItem } from "@/providers/Downloads/types";
import type { Settings } from "@/utils/atoms/settings";
import { getActivePlayerType } from "@/utils/atoms/settings";
import {
  type BitrateRequest,
  bitratesForFile,
  forcesOriginalFile,
  liveTvBitrateRequest,
  toBitrateRequest,
  toNativeQualityIndex,
  withDefaultBitrate,
} from "@/utils/bitrate";
import {
  getJellyfinHeaders,
  getJellyfinHeadersForUrl,
  hasHeaders,
  hasUrlLogin,
  isUrlForBaseUrl,
} from "@/utils/customHeaders";
import { resolveStartTicks } from "@/utils/directPlayer/sessionPosition";
import { episodeCode } from "@/utils/episodeLabel";
import { withAcceptLanguageForUrl } from "@/utils/jellyfin/acceptLanguage";
import { autoBitrateOptions } from "@/utils/jellyfin/autoBitrateOptions";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { resolveMaxStreamingBitrate } from "@/utils/jellyfin/maxStreamingBitrate";
import { getStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import { isLiveTvItem } from "@/utils/jellyfin/media/isLiveTvItem";
import { streamRequestUrl } from "@/utils/jellyfin/media/resumePlaylist";
import { getPlayingRunTimeTicks } from "@/utils/jellyfin/mediaSourceVersion";
import {
  getPlayMethod,
  type PlayMethod,
  parseTranscodeReasons,
} from "@/utils/jellyfin/playMethod";
import {
  getExternalSubtitleUrl,
  getMpvAudioId,
} from "@/utils/jellyfin/subtitleUtils";
import { type TrackTags, trackMenuText } from "@/utils/jellyfin/trackLabel";
import { logAndCaptureError } from "@/utils/log";
import { commonSubtitleLanguages } from "@/utils/opensubtitles/api";
import { resolvePlayerGestures } from "@/utils/playerGestures";
import { generateDeviceProfile } from "@/utils/profiles/native";
import { SEGMENT_SKIP_KEY, SEGMENT_SKIPPED_KEY } from "@/utils/segments";
import {
  getDisplayVideoDimensions,
  getEffectiveSubtitleMarginY,
  getSubtitleBaseScaleMultiplier,
} from "@/utils/subtitles";
import { buildSubtitleStyle } from "@/utils/subtitles/subtitleStyle";
import {
  buildAudioMenu,
  buildSubtitleMenu,
  burnedInDownloadSubtitle,
  type TrackMenuRow,
} from "@/utils/subtitles/trackMenu";
import { ticksToSeconds } from "@/utils/time";
import { getTrickplayInfo, trickplaySheetUrl } from "@/utils/trickplay";
import { linkCachedSubtitleDeliveryUrls } from "./externalSubtitles";
import type { PlayRequest } from "./playRequest";
import { resolveTrackIndexes } from "./resolveTrackIndexes";

export interface NativePlayerStreamSeed {
  url: string;
  serverUrl?: string;
  sessionId: string;
  mediaSource: MediaSourceInfo;
  requiredHttpHeaders?: Record<string, string>;
}

/**
 * Everything the coordinator needs to track the session that the config was
 * built for: session reporting, re-negotiation and next-episode carry-over.
 */
export interface NativePlayerSessionSeed {
  /** The account the stream was asked with: another can sign in before it plays. */
  api: Api | null;
  item: BaseItemDto;
  offline: boolean;
  downloadedItem: DownloadedItem | null;
  stream: NativePlayerStreamSeed;
  mediaSourceId?: string;
  /**
   * Kept as Auto, which the next item measures again once the detection is
   * old enough.
   */
  bitrateValue: BitrateRequest;
  /** The stream was asked for as the original file, see `forcesOriginalFile`. */
  forceOriginal: boolean;
  /**
   * The cap the stream was asked at, Auto's measure included; none for Max
   * or offline. A re-negotiation of the same item at the same quality reuses
   * it.
   */
  maxStreamingBitrate?: number;
  audioIndex?: number;
  subtitleIndex: number;
  startTicks: number;
  playMethod: PlayMethod;
  /**
   * ExoPlayer sidecars the config could not deliver, stream index → remote
   * URL (empty for mpv and offline). The coordinator fetches them after the
   * player is up and side-loads each into the running session; a retry after
   * a miss needs the URL, which the config has stripped from the stream by
   * then.
   */
  subtitleDelivery: { remoteUrls: Record<number, string> };
}

/** Localized labels for the native UI, built once per present. */
export const buildNativePlayerStrings = (
  t: TFunction,
): NativePlayerStrings => ({
  skipIntro: t(SEGMENT_SKIP_KEY.Intro),
  skipCredits: t(SEGMENT_SKIP_KEY.Outro),
  skipRecap: t(SEGMENT_SKIP_KEY.Recap),
  skipCommercial: t(SEGMENT_SKIP_KEY.Commercial),
  skipPreview: t(SEGMENT_SKIP_KEY.Preview),
  // Whole sentences rather than a "%SEGMENT% skipped" template: the agreement
  // follows the noun, so only the translator can write them.
  segmentSkippedIntro: t(SEGMENT_SKIPPED_KEY.Intro),
  segmentSkippedOutro: t(SEGMENT_SKIPPED_KEY.Outro),
  segmentSkippedRecap: t(SEGMENT_SKIPPED_KEY.Recap),
  segmentSkippedCommercial: t(SEGMENT_SKIPPED_KEY.Commercial),
  segmentSkippedPreview: t(SEGMENT_SKIPPED_KEY.Preview),
  nextEpisode: t("player.next_episode"),
  previousEpisode: t("player.previous_episode"),
  playNow: t("common.play"),
  cancel: t("common.cancel"),
  episodes: t("common.episodes"),
  speed: t("player.menu.speed"),
  audio: t("player.menu.audio"),
  subtitles: t("player.menu.subtitles"),
  chapters: t("chapters.title"),
  technicalInfo: t("player.menu.show_technical_info"),
  onScreenPeople: t("player.whos_on_screen"),
  playbackError: t("player.error"),
  close: t("common.close"),
  fullScreen: t("player.full_screen"),
  reset: t("library.filters.reset"),
  off: t("common.none"),
  quality: t("player.menu.quality"),
  subtitleSize: t("player.menu.subtitle_scale"),
  zoomToFill: t("player.zoom_to_fill"),
  pictureInPicture: t("player.picture_in_picture"),
  // Where the video was, while an external display plays it (iOS).
  playingOnExternalDisplay: t("player.playing_on_external_display"),
  subtitleSync: t("player.subtitle_sync"),
  audioSync: t("player.audio_sync"),
  volumeBoost: t("player.volume_boost"),
  dialogueBoost: t("player.dialogue_boost"),
  monoAudio: t("player.mono_audio"),
  rotate: t("player.rotate"),
  lockControls: t("player.lock_controls"),
  sleepTimer: t("player.sleep_timer"),
  sleepTimerOff: t("player.sleep_timer_off"),
  searchSubtitles: t("player.search_subtitles"),
  searchFailed: t("player.search_failed"),
  noSubtitlesFound: t("player.no_subtitles_found"),
  nowPlaying: t("player.now_playing"),
  // The Cast button reads as the header's: its name, then whether a receiver is connected.
  castButton: t("accessibility.cast_button"),
  castConnected: t("accessibility.cast_connected"),
  castNotConnected: t("accessibility.cast_not_connected"),
  castConnecting: t("cast.output.connecting"),
  // The remote player's TV button while the Cast session comes back.
  reconnecting: t("cast.output.reconnecting"),
  // The position bar's name for a screen reader; its value is the elapsed time.
  playbackPosition: t("accessibility.playback_position"),
  // The play button's name for a screen reader, read even while it shows a loading ring.
  play: t("syncplay.play"),
  pause: t("syncplay.pause"),
  unlock: t("player.unlock"),
  stillWatching: t("player.still_watching"),
  continueWatching: t("player.continue_watching"),
  // The remote player's way out of a failed send.
  playHere: t("player.play_here"),
  goBack: t("player.go_back"),
  // Native substitutes %TIME% (appends the time when a translation lacks
  // the placeholder, e.g. sv "slutar").
  endsAt: t("player.ends_at", { time: "%TIME%" }),
  live: t("player.live"),
  // Exit confirmation (TV Menu press — mirror of useRemoteControl's alert).
  // Native substitutes %TITLE% with the current item's title.
  stop: t("common.stop"),
  stopPlayback: t("player.stopPlayback"),
  stopPlayingTitle: t("player.stopPlayingTitle", { title: "%TITLE%" }),
  stopPlayingConfirm: t("player.stopPlayingConfirm"),
  // What the error card says under its title, in place of mpv's own text.
  playbackFailed: t("player.an_error_occurred_while_playing_the_video"),
  more: t("tabs.more"),
  skipBack: t("audiobooks.settings.skip_back"),
  skipForward: t("audiobooks.settings.skip_forward"),
  previousChapter: t("audiobooks.previous_chapter"),
  nextChapter: t("audiobooks.next_chapter"),
  mute: t("cast.output.mute"),
  unmute: t("cast.output.unmute"),
  volume: t("cast.output.volume"),
  hashMatch: t("player.hash_match"),
  // Read by a screen reader only.
  brightness: t("accessibility.brightness"),
  scrubPreview: t("accessibility.scrub_preview"),
  downloadSubtitle: t("accessibility.download_subtitle"),
  hearingImpaired: t("accessibility.hearing_impaired"),
  // The badge of a machine translated subtitle.
  aiTranslated: t("player.ai_translated"),
  // The lines of the technical info panel.
  techPlayMethod: t("player.technical_info.play_method"),
  techTranscodeReasons: t("player.technical_info.transcode_reasons"),
  techVideoCodec: t("player.technical_info.video_codec"),
  techAudioCodec: t("player.technical_info.audio_codec"),
  techResolution: t("player.technical_info.resolution"),
  techRenderFps: t("player.technical_info.render_fps"),
  techVideoBitrate: t("player.technical_info.video_bitrate"),
  techAudioBitrate: t("player.technical_info.audio_bitrate"),
  techDecoder: t("player.technical_info.decoder_label"),
  techDecoderType: t("player.technical_info.decoder_type"),
  techBuffer: t("player.technical_info.buffer_label"),
  techDroppedFrames: t("player.technical_info.dropped_frames_label"),
  techPrimaries: t("player.technical_info.primaries"),
  techGamma: t("player.technical_info.gamma"),
  techVoDriver: t("home.settings.vo_driver.vo_mode"),
});

const mapOrientationLock = (
  lock: OrientationLockType | undefined,
): "landscape" | "none" => {
  switch (lock) {
    case OrientationLock.PORTRAIT:
    case OrientationLock.PORTRAIT_UP:
    case OrientationLock.PORTRAIT_DOWN:
    case OrientationLock.DEFAULT:
    case OrientationLock.ALL:
      return "none";
    default:
      // LANDSCAPE / LANDSCAPE_LEFT / LANDSCAPE_RIGHT and the unset case:
      // video playback defaults to landscape like the JS player route.
      return "landscape";
  }
};

/** Mirror of hooks/usePlaybackSpeed.ts (media > series > default). */
const resolveInitialPlaybackSpeed = (
  item: BaseItemDto,
  settings: Settings,
): number => {
  let speed = settings.defaultPlaybackSpeed;
  if (item.SeriesId && settings.playbackSpeedPerShow[item.SeriesId]) {
    speed = settings.playbackSpeedPerShow[item.SeriesId];
  }
  if (item.Id && settings.playbackSpeedPerMedia[item.Id] !== undefined) {
    speed = settings.playbackSpeedPerMedia[item.Id];
  }
  return speed ?? 1.0;
};

const toFileUri = (path: string): string =>
  path.startsWith("/") ? `file://${path}` : path;

/**
 * Trickplay descriptor with fully-formed per-sheet URLs so the native side
 * needs no URL templating (offline uses the downloaded sheet files — same
 * path shape as hooks/useTrickplay.ts getTrickplayUrl).
 */
export const buildTrickplayDescriptor = (
  item: BaseItemDto,
  options: {
    api: Api | null;
    offline: boolean;
    downloadedItem: DownloadedItem | null;
    /** The playing version; its thumbnails differ from the primary's. */
    mediaSourceId?: string | null;
  },
): NativePlayerTrickplay | undefined => {
  const info = getTrickplayInfo(item, options.mediaSourceId);
  if (!info) return undefined;
  const { Interval, TileWidth, TileHeight, Width, Height } = info.data;
  if (!Interval || !TileWidth || !TileHeight || !Width || !Height) {
    return undefined;
  }

  const sheetUrls: string[] = [];
  for (let index = 0; index < info.totalImageSheets; index++) {
    if (options.offline && options.downloadedItem?.trickPlayData?.path) {
      sheetUrls.push(
        toFileUri(`${options.downloadedItem.trickPlayData.path}${index}.jpg`),
      );
    } else if (options.api && item.Id) {
      sheetUrls.push(
        trickplaySheetUrl(
          options.api,
          item.Id,
          info.resolution,
          index,
          info.sourceId,
        ),
      );
    }
  }
  if (sheetUrls.length === 0) return undefined;

  return {
    intervalMs: Interval,
    tileCols: TileWidth,
    tileRows: TileHeight,
    thumbWidth: Width,
    thumbHeight: Height,
    sheetUrls,
    // Downloaded sheets are file:// URIs and match nothing, so this resolves
    // to undefined offline.
    headers: getJellyfinHeadersForUrl(sheetUrls[0], options.api?.basePath),
  };
};

/** The cast the player can recognize: those with a portrait on the server. */
export const buildOnScreenPeople = (
  item: BaseItemDto,
  api: Api,
): NativePlayerPerson[] => {
  const seen = new Set<string>();
  const people: NativePlayerPerson[] = [];
  for (const person of item.People ?? []) {
    if (person.Type !== "Actor" && person.Type !== "GuestStar") continue;
    const { Id: id, Name: name } = person;
    // An actor with two characters is listed twice.
    if (!id || !name || seen.has(id)) continue;
    const imageUrl = getItemImageUrl(api, person, "primary", {
      height: ON_SCREEN_PORTRAIT_HEIGHT_PX,
      pixels: true,
    });
    if (!imageUrl) continue;
    seen.add(id);
    people.push({
      id,
      name,
      role: person.Role || undefined,
      imageUrl,
    });
    if (people.length === MAX_ON_SCREEN_PEOPLE) break;
  }
  return people;
};

/**
 * ISO 639-2/T → /B. Jellyfin's CultureDto.ThreeLetterISOLanguageName carries
 * .NET-style /T codes ("fra", "deu"), while the search languages and the
 * OpenSubtitles 3→2 mapping use /B codes ("fre", "ger") — an unmapped /T code
 * matches neither the picker nor the fallback search. ron maps to the app
 * list's existing "rom" entry rather than the standard "rum".
 */
const ISO_639_2_T_TO_B: Record<string, string> = {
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
  ron: "rom",
  slk: "slo",
  sqi: "alb",
  zho: "chi",
};

/** The subtitle search's languages, and the one it starts on: the user's subtitle language, else English. */
export const subtitleSearchLanguageOptions = (
  settings: Settings,
  t: TFunction,
) => ({
  subtitleSearchLanguages: commonSubtitleLanguages(t),
  subtitleSearchDefaultLanguage: (() => {
    const raw =
      settings.defaultSubtitleLanguage?.ThreeLetterISOLanguageName?.toLowerCase();
    if (!raw) return "eng";
    return ISO_639_2_T_TO_B[raw] ?? raw;
  })(),
});

/**
 * Menu display models for the native track menus. Selection stays in JS —
 * these only carry labels, Jellyfin indices and the requiresReload flag
 * (burned-in subtitle / audio-under-transcode → stream re-negotiation).
 */
/** The words of the track rows' detail lines, in the app's language. */
export const trackTagLabels = (t: TFunction): TrackTags => ({
  forced: t("common.track_forced"),
  default: t("common.track_default"),
  external: t("common.track_external"),
});

export const buildTrackMenus = (options: {
  mediaSource: MediaSourceInfo;
  audioIndex: number | undefined;
  subtitleIndex: number;
  offline: boolean;
  downloadedItem: DownloadedItem | null;
  offLabel: string;
  /** Localized tag for the original-language audio track. */
  originalLabel: string;
  /** Localized label of the subtitle a transcoded download burned in. */
  burnedInLabel: (subtitle: string) => string;
  /** The localized name of a quality (`bitrateLabel`). */
  qualityLabel: (bitrate: Bitrate) => string;
  /** The quality the stream plays at, marked in the quality menu. */
  bitrateValue: BitrateRequest;
  /** Client-side downloaded sidecar subtitle, listed after the server tracks. */
  localSubtitle?: { label: string; selected: boolean };
  /** The flags a row's detail line names (`trackTagLabels`). */
  trackTags: TrackTags;
}): NativePlayerTrackMenus => {
  const isTranscoding = Boolean(options.mediaSource.TranscodingUrl);
  const streams = options.mediaSource.MediaStreams ?? [];

  // A transcoded stream (and a transcoded download) only carries the audio
  // track that was encoded into it — other tracks require re-negotiation
  // (online) or simply don't exist (offline download).
  const offlineTranscoded =
    options.offline && options.downloadedItem?.userData?.isTranscoded === true;

  const menuLabel = (stream: MediaStream) =>
    trackMenuText(stream, options.trackTags).label;
  // The second line of a server row, looked up by its index: the shared rows carry the label only.
  const streamsByIndex = new Map(streams.map((s) => [s.Index, s]));
  const toMenuItem = (row: TrackMenuRow): NativePlayerTrackMenuItem => {
    const stream =
      row.kind === "server" ? streamsByIndex.get(row.index) : undefined;
    const detail = stream
      ? trackMenuText(stream, options.trackTags).detail
      : undefined;
    return {
      label: row.label,
      ...(detail ? { detail } : {}),
      jellyfinIndex: row.index,
      selected: row.selected,
      requiresReload: row.requiresReload,
    };
  };

  const subtitleItems: NativePlayerTrackMenuItem[] = buildSubtitleMenu(
    streams,
    {
      selectedIndex: options.subtitleIndex,
      offLabel: options.offLabel,
      isTranscoding,
      offline: options.offline,
      // The same burned-in row as the JS player's menu.
      offlineTranscoded: offlineTranscoded
        ? {
            burnedInIndex:
              options.downloadedItem?.userData?.subtitleStreamIndex,
          }
        : undefined,
      burnedInLabel: options.burnedInLabel,
      formatLabel: menuLabel,
      localSubs: options.localSubtitle
        ? // The native session carries at most one sidecar, so it always occupies
          // position 0 of the shared block. The path is unused here — selection
          // comes back over the bridge as an index and the coordinator owns the
          // file — so an empty string keeps the row shape honest.
          [{ name: options.localSubtitle.label, filePath: "" }]
        : undefined,
    },
  ).map(toMenuItem);

  const audioItems: NativePlayerTrackMenuItem[] = buildAudioMenu(streams, {
    selectedIndex: options.audioIndex,
    isTranscoding,
    offlineTranscoded,
    formatLabel: menuLabel,
    originalLabel: options.originalLabel,
  }).map(toMenuItem);

  // Quality/bitrate menu (JS DropdownView parity): online only; changing it
  // always re-negotiates the stream, so every entry is requiresReload.
  const qualityItems: NativePlayerTrackMenuItem[] = options.offline
    ? []
    : bitratesForFile(options.mediaSource, options.bitrateValue).map(
        (bitrate) => {
          const index = toNativeQualityIndex(toBitrateRequest(bitrate));
          return {
            label: options.qualityLabel(bitrate),
            jellyfinIndex: index,
            selected: index === toNativeQualityIndex(options.bitrateValue),
            requiresReload: true,
          };
        },
      );

  return { subtitles: subtitleItems, audio: audioItems, quality: qualityItems };
};

/** What a player screen shows of the item, the remote one included. */
export const buildMetadata = (
  item: BaseItemDto,
  api: Api | null,
  mediaSource?: MediaSourceInfo | null,
) => {
  const isEpisode = item.Type === "Episode";
  let subtitle: string | undefined;
  if (isEpisode) {
    subtitle = [item.SeriesName, episodeCode(item)].filter(Boolean).join(" · ");
  } else if (item.ProductionYear) {
    subtitle = String(item.ProductionYear);
  }

  const artworkUri = getItemImageUrl(api, item, "primary", {
    width: 500,
    pixels: true,
  });

  const runTimeTicks = getPlayingRunTimeTicks(item, mediaSource);

  return {
    itemId: item.Id ?? undefined,
    title: item.Name ?? undefined,
    subtitle: subtitle || undefined,
    artworkUri: artworkUri ?? undefined,
    // Fetched natively for the Control Center, so it needs the headers too.
    artworkHeaders: getJellyfinHeadersForUrl(artworkUri, api?.basePath),
    isEpisode,
    durationSec: runTimeTicks ? ticksToSeconds(runTimeTicks) : undefined,
  };
};

/**
 * Replicates direct-player.tsx's fetchItemData + fetchStreamData + videoSource
 * as one async function for the presented native player. Segments, the
 * next-episode preview and the episode list arrive later via updateSegments /
 * updateNextEpisode / updateEpisodeList (they need queries the caller owns).
 */
export async function buildNativePlayerConfig(params: {
  api: Api | null;
  userId: string | undefined;
  settings: Settings;
  subtitleSizeLocked?: boolean;
  req: PlayRequest;
  getDownloadedItemById: (id: string) => DownloadedItem | undefined;
  strings: NativePlayerStrings;
  /**
   * Tag for the original-language audio track. Not part of `strings`: the
   * track labels are finished in JS, the native chrome never composes them.
   */
  originalLabel: string;
  /** The name of a quality, finished in JS for the same reason. */
  qualityLabel: (bitrate: Bitrate) => string;
  /** The label of a subtitle a download burned in, finished in JS too. */
  burnedInLabel: (subtitle: string) => string;
  /** The words of the track rows' detail lines, finished in JS for the same reason. */
  trackTags: TrackTags;
  /** Skip the item refetch when the caller already has it (episode switch). */
  item?: BaseItemDto;
  /** The output sheet's texts, for the player's Cast button. */
  outputPickerStrings?: Partial<OutputPickerStrings>;
  /**
   * The cap of a re-negotiation of the same item at the same quality (a
   * track change): the stream it replaces was asked at it, and measuring Auto
   * again while that stream still downloads would measure what it leaves.
   */
  maxStreamingBitrate?: { value: number | undefined };
  /**
   * Another stream still plays over the link, a swap's outgoing one: Auto
   * keeps the measure before rather than measure what that stream leaves.
   */
  linkInUse?: boolean;
  /** Aborted once nobody waits for this play. */
  signal?: AbortSignal;
}): Promise<{
  config: NativePlayerConfig;
  seed: NativePlayerSessionSeed;
} | null> {
  const { api, userId, settings, req, strings } = params;
  const offline = req.offline;

  // 1. Item (+ download record when offline)
  let item = params.item ?? null;
  let downloadedItem: DownloadedItem | null = null;
  if (offline) {
    downloadedItem = params.getDownloadedItemById(req.itemId) ?? null;
    if (!item) item = (downloadedItem?.item as BaseItemDto) ?? null;
    if (!downloadedItem) return null;
  } else if (!item) {
    if (!api) return null;
    const res = await getLibraryApi(api).getItem({
      itemId: req.itemId,
      userId,
    });
    item = res.data;
  }
  if (!item?.Id) return null;

  const startTicks = resolveStartTicks(
    req.playbackPositionTicks,
    item.UserData?.PlaybackPositionTicks,
    item,
  );
  // Callers that already resolved tracks (the item pages) pass them in; the
  // ones that can't — top shelf, WebSocket Play commands, any bare
  // playMedia({ itemId }) — would otherwise fall through to the server's
  // defaults, silently bypassing the per-series memory and the language
  // preferences. Offline, the download record outranks any such resolution.
  const { audioIndex, subtitleIndex: resolvedSubtitleIndex } =
    resolveTrackIndexes({
      item,
      settings,
      offline,
      downloaded: downloadedItem?.userData,
      requested: {
        audioIndex: req.audioIndex,
        subtitleIndex: req.subtitleIndex,
        mediaSourceId: req.mediaSourceId,
      },
    });
  // A subtitle burned into the download shows whatever was asked for (the next
  // episode asks by language): another one would draw over it, with no row left
  // in the menu to turn it off.
  const subtitleIndex =
    burnedInDownloadSubtitle(downloadedItem)?.Index ?? resolvedSubtitleIndex;
  // A request that names no quality (a Play command from another client, a
  // Top Shelf tile, a SyncPlay group) plays at the default one, but for Live
  // TV, which plays uncapped.
  const bitrateValue = withDefaultBitrate(
    liveTvBitrateRequest(item, req.bitrateValue),
    settings.defaultBitrate,
  );
  const forceOriginal =
    !offline && forcesOriginalFile(bitrateValue, settings, item);
  // The decoding engine — device profile and config must agree on it (see
  // getActivePlayerType).
  const engine = getActivePlayerType(settings);

  // 2. Stream (offline: local file; online: PlaybackInfo negotiation with the
  // mpv device profile — the native player renders through the MPV engine)
  let stream: NativePlayerStreamSeed;
  // ExoPlayer sidecars the config could not deliver from the cache, index →
  // remote URL. Empty for mpv, which fetches its own sidecars, and offline.
  let subtitleRemoteUrls: Record<number, string> = {};
  let maxStreamingBitrate: number | undefined;
  if (offline && downloadedItem) {
    stream = {
      url: downloadedItem.videoFilePath,
      sessionId: "",
      mediaSource: downloadedItem.mediaSource,
    };
  } else {
    if (!api || !userId) return null;
    maxStreamingBitrate = params.maxStreamingBitrate
      ? params.maxStreamingBitrate.value
      : await resolveMaxStreamingBitrate(
          api,
          bitrateValue,
          autoBitrateOptions(settings),
          { linkInUse: params.linkInUse === true },
        );
    const res = await getStreamUrl({
      api,
      item,
      startTimeTicks: startTicks,
      userId,
      audioStreamIndex: audioIndex,
      maxStreamingBitrate,
      mediaSourceId: req.mediaSourceId,
      subtitleStreamIndex: subtitleIndex,
      forceOriginal,
      deviceProfile: generateDeviceProfile({
        player: engine,
        audioMode: settings.audioTranscodeMode,
      }),
      player: engine,
      signal: params.signal,
    });
    if (!res?.url || !res.mediaSource || !res.sessionId) return null;
    stream = {
      url: res.url,
      serverUrl: res.serverUrl,
      sessionId: res.sessionId,
      mediaSource: res.mediaSource,
      requiredHttpHeaders: res.requiredHttpHeaders,
    };

    // ExoPlayer only: a sidecar it fetches itself over a slow path wedges its
    // pipeline, observed as a minutes-long next-episode stall behind a reverse
    // proxy. Link the sidecars already in the cache (the next-episode warm's
    // carry) synchronously, strip every remote URL so none can reach the
    // engine, and hand the rest to the coordinator as a background plan — it
    // fetches after the player is up and side-loads each into the running
    // session. This used to run the whole prefetch inline, which put up to the
    // entire budget between the play tap and the player appearing. mpv opens
    // each sidecar on a thread of its own with its core unlocked (sub-add), so
    // a slow one delays only that track: it keeps fetching them itself and
    // needs none of this.
    if (engine === "exoplayer") {
      try {
        subtitleRemoteUrls = linkCachedSubtitleDeliveryUrls({
          mediaSource: res.mediaSource,
          item,
          api,
        });
      } catch (error) {
        // Subtitles are optional: an unexpected failure here plays the stream
        // without sidecars, rather than not at all.
        logAndCaptureError("NativePlayer subtitle linking failed", error, {
          itemId: item.Id,
        });
      }
    }
  }

  const mediaSource = stream.mediaSource;
  const isTranscoding = Boolean(mediaSource.TranscodingUrl);
  const playMethod = getPlayMethod(stream, offline);

  // 3. External subtitles + initial audio (mirror of the videoSource memo)
  const externalSubs = mediaSource.MediaStreams?.filter(
    (s) => s.Type === "Subtitle" && s.DeliveryMethod === "External",
  )
    .map((s) => getExternalSubtitleUrl(s, { offline, basePath: api?.basePath }))
    .filter((u): u is string => !!u);

  const initialAudioId = getMpvAudioId(mediaSource, audioIndex, isTranscoding);
  const videoStream = mediaSource.MediaStreams?.find((s) => s.Type === "Video");
  const videoDimensions = getDisplayVideoDimensions(
    videoStream?.Width,
    videoStream?.Height,
    videoStream?.Rotation,
  );

  // 4. Headers, online only
  let headers: Record<string, string> | undefined;
  if (!offline) {
    const built: Record<string, string> = {};
    const requestUrl = streamRequestUrl(stream.url, api?.basePath);
    const isRemoteStream =
      mediaSource.IsRemote && mediaSource.Protocol === "Http";
    // What the source requires is for whoever fetches it: the server, unless
    // the player streams the source's own Path (remote and not transcoded).
    const required =
      isRemoteStream && !mediaSource.TranscodingUrl
        ? stream.requiredHttpHeaders
        : undefined;
    // Only for what the Jellyfin server serves, a remote source it transcodes
    // included, and never next to headers the source requires or to the login
    // in its address.
    if (
      !isRemoteStream ||
      (!!requestUrl &&
        !hasHeaders(required) &&
        !hasUrlLogin(requestUrl) &&
        isUrlForBaseUrl(requestUrl, api?.basePath ?? ""))
    ) {
      built.Authorization = STREAM_AUTHORIZATION;
    }
    // Custom proxy auth headers, but only when the stream really comes from
    // the Jellyfin server: MPV applies headers to every request it makes, so
    // sending them with a remote/external stream would leak them.
    Object.assign(
      built,
      getJellyfinHeadersForUrl(requestUrl, api?.basePath) ?? {},
    );
    Object.assign(built, required);
    // Last, so a custom or required header of the same name is kept as is.
    const withLanguage = withAcceptLanguageForUrl(
      built,
      requestUrl,
      api?.basePath,
    );
    if (Object.keys(withLanguage).length > 0) headers = withLanguage;
  }

  // The Cast button hands the video off to a receiver: online, where Cast and the output sheet exist (the module
  // answers unavailable on a TV and a Mac). Not tied to SyncPlay: the player hides it while it plays for a group, and
  // shows it once the group is left, which this config, built once, could not follow.
  const castAllowed = !offline && isCastAvailable();

  const gestures = resolvePlayerGestures(settings);

  const config: NativePlayerConfig = {
    stream: {
      url: stream.url,
      serverUrl: stream.serverUrl,
      headers,
      externalSubtitles:
        externalSubs && externalSubs.length > 0 ? externalSubs : undefined,
      startPositionSec: ticksToSeconds(startTicks),
      autoplay: true,
      initialAudioMpvId: initialAudioId,
      playMethod,
      transcodeReasons: parseTranscodeReasons(mediaSource.TranscodingUrl),
      // MPV-only: mpv's demuxer-cache knobs. ExoPlayer derives its
      // LoadControl internally and the settings UI hides these when it is
      // the engine — sending them would imply stale hidden values still
      // steer Exo playback.
      cacheConfig:
        engine === "mpv"
          ? {
              enabled: settings.mpvCacheEnabled,
              cacheSeconds: settings.mpvCacheSeconds,
              maxBytes: settings.mpvDemuxerMaxBytes,
              maxBackBytes: settings.mpvDemuxerMaxBackBytes,
            }
          : undefined,
      videoWidth: videoDimensions.width,
      videoHeight: videoDimensions.height,
      // Only sent when the user opted in — the native side never reads
      // settings, so an opted-out player must not carry the rate at all.
      contentFrameRate:
        settings.matchRefreshRate === true
          ? (videoStream?.RealFrameRate ?? undefined)
          : undefined,
      // The native chrome never sees the item: this is all it knows of a
      // channel, which it would otherwise open as a film.
      isLive: isLiveTvItem(item),
    },
    // Same source of truth as the device profile above: the engine the
    // chrome must decode with. Ignored by iOS's mpv-only chrome.
    engine,
    // MPV-only, like cacheConfig, and Android-only, like the setting: the
    // driver mpv renders through there.
    voDriver:
      Platform.OS === "android" && engine === "mpv"
        ? settings.mpvVoDriver
        : undefined,
    metadata: buildMetadata(item, api, mediaSource),
    // Episode-list and next-episode thumbnails are fetched natively, so they
    // need the headers as well. Offline URLs are local and match nothing.
    imageHeaders: offline
      ? undefined
      : (() => {
          const headers = getJellyfinHeaders(api?.basePath);
          return hasHeaders(headers) ? headers : undefined;
        })(),
    // The faces are found and compared by the Apple player only.
    people:
      api && !offline && Platform.OS === "ios"
        ? buildOnScreenPeople(item, api)
        : undefined,
    chapters:
      item.Chapters?.map((c) => ({
        name: c.Name ?? undefined,
        startSec: ticksToSeconds(c.StartPositionTicks ?? 0),
      })) ?? [],
    trickplay: buildTrickplayDescriptor(item, {
      api,
      offline,
      downloadedItem,
      mediaSourceId: mediaSource.Id,
    }),
    tracks: buildTrackMenus({
      mediaSource,
      audioIndex,
      subtitleIndex,
      offline,
      downloadedItem,
      offLabel: strings.off ?? "None",
      originalLabel: params.originalLabel,
      burnedInLabel: params.burnedInLabel,
      qualityLabel: params.qualityLabel,
      bitrateValue,
      trackTags: params.trackTags,
    }),
    subtitleStyle: {
      ...buildSubtitleStyle(settings, {
        scaleLocked: params.subtitleSizeLocked === true,
        marginY:
          settings.subtitleMarginY === undefined
            ? undefined
            : getEffectiveSubtitleMarginY(settings.subtitleMarginY),
        subtitle: mediaSource.MediaStreams?.find(
          (s) => s.Type === "Subtitle" && s.Index === subtitleIndex,
        ),
      }),
      renderScaleMultiplier:
        Platform.OS === "android"
          ? // Per-ENGINE calibration — the same value getEffectiveSubtitleScale
            // applies on the JS route for the same engine: mpv keeps its
            // renderer calibration, ExoPlayer its tested 0.6x Android TV
            // compensation (its SubtitleView renders larger). Calibrating the
            // exo chrome as mpv made its subtitles oversized.
            getSubtitleBaseScaleMultiplier(getActivePlayerType(settings))
          : undefined,
    },
    ui: {
      // TV: no orientation, no PiP (v1), no haptics, and volume/brightness
      // belong to the remote/HDMI-CEC — the phone-only chrome stays off.
      orientationLock: Platform.isTV
        ? "none"
        : mapOrientationLock(settings.defaultVideoOrientation),
      allowPip: !Platform.isTV,
      seekForwardSec: settings.forwardSkipTime,
      seekBackwardSec: settings.rewindSkipTime,
      initialPlaybackSpeed: resolveInitialPlaybackSpeed(item, settings),
      hapticsEnabled: !Platform.isTV && !settings.disableHapticFeedback,
      showVolumeSlider: !Platform.isTV && !settings.hideVolumeSlider,
      showBrightnessSlider: !Platform.isTV && !settings.hideBrightnessSlider,
      // Touch gestures — no equivalent on the Siri remote. Resolved with the
      // master switch, as the JS player does.
      horizontalSwipeSeekEnabled:
        !Platform.isTV && gestures.horizontalSwipeSkip,
      brightnessSwipeEnabled: !Platform.isTV && gestures.brightnessSwipe,
      volumeSwipeEnabled: !Platform.isTV && gestures.volumeSwipe,
      holdToSpeedEnabled: !Platform.isTV && gestures.holdToSpeed,
      holdToSpeedRate: settings.holdToSpeedRate,
      pinchToZoomEnabled: !Platform.isTV && gestures.pinchToZoom,
      doubleTapToSeekEnabled: !Platform.isTV && gestures.doubleTapToSeek,
      confirmExitEnabled: settings.confirmBeforeStoppingPlayback,
      // Server search needs connectivity; the OpenSubtitles fallback needs
      // the network either way — offline sessions hide the entry.
      subtitleSearchEnabled: !offline && !!api,
      ...subtitleSearchLanguageOptions(settings, i18next.t),
      strings,
      allowCast: castAllowed,
      outputPickerStrings: castAllowed ? params.outputPickerStrings : undefined,
    },
  };

  return {
    config,
    seed: {
      api,
      item,
      offline,
      downloadedItem,
      stream,
      mediaSourceId: req.mediaSourceId ?? mediaSource.Id ?? undefined,
      bitrateValue,
      forceOriginal,
      maxStreamingBitrate,
      audioIndex,
      subtitleIndex,
      startTicks,
      playMethod,
      subtitleDelivery: { remoteUrls: subtitleRemoteUrls },
    },
  };
}
