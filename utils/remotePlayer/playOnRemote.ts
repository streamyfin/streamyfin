import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import type { TFunction } from "i18next";
import type { createStore } from "jotai";
import { AUTO_BITRATE_VALUE } from "@/constants/Bitrate";
import {
  CAST_CONNECTED_SESSION_WAIT_MS,
  RECEIVER_ITEM_LOOKUP_TIMEOUT_MS,
  RECEIVER_UNCAPPED_BITRATE,
} from "@/constants/Cast";
import {
  currentRemoteSession,
  loadOnReceiver,
  onCastSessionEvent,
  type RemoteSession,
  type RemoteTarget,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import {
  CAST_OTHER_SESSION_ERROR_CODE,
  type ReceiverPlayItem,
  type ReceiverPlayRequest,
  type RemoteLoadResult,
  type RemotePlaybackState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import {
  dismissNativePlayer,
  isNativePlayerPresented,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import {
  showRemotePlayerFailure,
  updateRemotePlayerTint,
} from "@/modules/mpv-player/src/RemotePlayerPresentation";
import type {
  RemotePlayerPresentConfig,
  RemotePlayerTint,
} from "@/modules/mpv-player/src/RemotePlayerPresentation.types";
import { userAtom } from "@/utils/atoms/api";
import {
  playerOpensByItselfAtom,
  playerPanelPinnedAtom,
} from "@/utils/atoms/playerPanel";
import { remoteForeignAtom, remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { effectiveSettingsAtom, type Settings } from "@/utils/atoms/settings";
import { type BitrateRequest, liveTvBitrateRequest } from "@/utils/bitrate";
import {
  receiverNameFor,
  takeReceiverTurn,
  toReceiverRequest,
} from "@/utils/cast/jellyfinReceiver";
import { playOnNotStartedMessage } from "@/utils/cast/playOnNotStartedMessage";
import { remoteErrorMessage } from "@/utils/cast/receiverLoadErrorMessage";
import { autoBitrateOn, bitrateRequestFor } from "@/utils/cast/remoteQuality";
import { getJellyfinHeaders } from "@/utils/customHeaders";
import { extractImageColor } from "@/utils/imageColors";
import { autoBitrateOptions } from "@/utils/jellyfin/autoBitrateOptions";
import { resolveMaxStreamingBitrate } from "@/utils/jellyfin/maxStreamingBitrate";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { closeAudioScreen } from "@/utils/player/closeAudioScreen";
import { fetchAndParseSegments, toNativeSegments } from "@/utils/segments";
import { secondsToTicks } from "@/utils/time";
import { type BoundedQueue, boundedEpisodeQueue } from "./boundedEpisodeQueue";
import {
  buildReducedRemotePlayerConfig,
  buildRemotePlayerConfig,
  mediaSourceOf,
} from "./buildRemotePlayerConfig";
import {
  episodeAfter,
  remoteEpisodeList,
  remoteNextUp,
} from "./remoteEpisodes";
import { openRemoteScreen, updateRemoteScreen } from "./remotePlayerScreen";
import { remoteTint } from "./remoteTint";
import { type SeriesEpisode, seriesEpisodes } from "./seriesEpisodes";

/** What to play on the receiver: an item, where to start, and the streams chosen for it. */
export interface ReceiverPlay {
  item: BaseItemDto;
  positionTicks: number;
  mediaSourceId?: string;
  audioIndex?: number;
  subtitleIndex?: number;
}

/** How a send went; whatever did not start carries the sentence to show. */
export type SendResult =
  | { status: "loaded" }
  | { status: "superseded" }
  | { status: "notStarted"; message: string }
  /** `noScreen`: the TV did not start it, and no screen was open to say so. */
  | { status: "failed"; message: string; noScreen?: true };

/** The account a send goes under, with a store that can also say what the remote player shows. */
export interface RemotePlayDeps {
  api: Api;
  userId: string;
  store: Pick<ReturnType<typeof createStore>, "get" | "set">;
  t: TFunction;
}

/** Counts sends, so an older one's tint or outcome never lands over a newer one's screen. */
let sends = 0;
/** The tint the newest send faded in, carried by the config that later takes the screen in place. */
let shownTint: { send: number; tint: RemotePlayerTint } | null = null;

/** The send taking the screen now: the next waits for it, or both would hear none is up and present twice. */
let screenTaking: Promise<unknown> = Promise.resolve();

/** `notOpened`: none is up, and none may open without a press. */
type ScreenTaken = "shown" | "notOpened" | "superseded";

/**
 * Shows `config` for `send`: in place when the screen is up (as `inPlace`, which may keep what the screen shows),
 * opened otherwise. `byItself`: no press asks for the screen, so one opens only where it may, and the audio screen
 * makes way first. `superseded` when a newer send, a close or a stale press came before it could present, which
 * leaves the screen to that one. A native refusal rejects.
 */
const takeScreen = (
  store: RemotePlayDeps["store"],
  config: RemotePlayerPresentConfig,
  send: number,
  {
    inPlace = config,
    byItself = false,
    isStale,
  }: {
    inPlace?: RemotePlayerPresentConfig;
    byItself?: boolean;
    isStale?: () => boolean;
  } = {},
): Promise<ScreenTaken> => {
  const take = screenTaking.then(async (): Promise<ScreenTaken> => {
    if (await updateRemoteScreen(store, inPlace)) return "shown";
    if (send !== sends) return "superseded";
    if (byItself) {
      if (!store.get(playerOpensByItselfAtom)) return "notOpened";
      // Native shows one player's screen at a time.
      await closeAudioScreen(store);
      if (isStale?.() || send !== sends) return "superseded";
    }
    await openRemoteScreen(store, config);
    return "shown";
  });
  screenTaking = take.catch(() => {});
  return take;
};

/** Where the sends are: one made or a close since a mark moves it, and what was read before lands nowhere. */
export const remoteSendMark = (): number => sends;

/**
 * The remote player closed: the play it showed is forgotten, and a send or a follow still on its way writes nothing,
 * so a later change on the TV does not open the screen again by itself.
 */
export const forgetRemotePlay = (store: RemotePlayDeps["store"]): void => {
  sends += 1;
  shownTint = null;
  store.set(remotePlayAtom, null);
  store.set(remoteForeignAtom, null);
};

/** The sentence for a load the TV did not start, or null when it did or a later load replaced it. */
export const notStartedMessage = (
  deps: Pick<RemotePlayDeps, "t">,
  result: RemoteLoadResult,
  remote: Pick<RemoteTarget, "kind" | "name">,
): string | null => {
  if (remote.kind === "playon")
    return playOnNotStartedMessage(deps.t, result, remote.name);
  switch (result.outcome) {
    case "timedOut":
      // A TV that cannot reach the server and a Cast connection gone deaf time out alike: the sentence names both.
      return deps.t("player.remote_did_not_start");
    case "failed":
      return remoteErrorMessage(deps.t, result.error);
    case "notSent":
      return deps.t("cast.output.failed");
    default:
      return null;
  }
};

/** The artwork's color, faded in once known; never waited for, and dropped once a newer send owns the screen. */
const followTint = async (
  config: RemotePlayerPresentConfig,
  send: number,
): Promise<void> => {
  const { artworkUri, artworkHeaders } = config.metadata;
  if (!artworkUri) return;
  try {
    const color = await extractImageColor(artworkUri, artworkHeaders, {
      vivid: true,
    });
    if (color === null || send !== sends) return;
    const tint = remoteTint(color);
    shownTint = { send, tint };
    await updateRemotePlayerTint(tint);
  } catch (error) {
    // An artwork that does not load leaves the neutral, which reads as well.
    writeErrorLog("The remote player's tint could not be read", error);
  }
};

/** The item's segments in the user's skip modes; none when the server cannot say, as they never fail a play. */
const segmentsOf = async (
  deps: RemotePlayDeps,
  item: BaseItemDto,
): Promise<RemotePlayerPresentConfig["segments"]> => {
  if (!item.Id) return [];
  try {
    return toNativeSegments(
      await fetchAndParseSegments(item.Id, deps.api),
      deps.store.get(effectiveSettingsAtom),
    );
  } catch (error) {
    writeErrorLog("The segments of what the TV plays could not be read", error);
    return [];
  }
};

/**
 * The segments of an item a follow showed, in place once read: never waited for, as a send does not (before 10.11
 * they are two reads). The update keeps the tracks the TV took and the tint read since.
 */
const showSegmentsLater = (
  deps: RemotePlayDeps,
  config: RemotePlayerPresentConfig,
  play: ReceiverPlay,
  remote: RemoteTarget,
  send: number,
): void => {
  segmentsOf(deps, play.item)
    .then(async (segments) => {
      if (segments.length === 0 || send !== sends) return;
      const held = deps.store.get(remotePlayAtom)?.play;
      const current = held && held.item.Id === play.item.Id ? held : play;
      await updateRemoteScreen(deps.store, {
        ...config,
        segments,
        tracks: configFor(deps, current, remote, [], null).tracks,
        tint: shownTint?.send === send ? shownTint.tint : config.tint,
      });
    })
    .catch((error) =>
      writeErrorLog("The remote player's segments could not be shown", error),
    );
};

/** What the screen shows of `play` on `remote`; the tint fades in once read. */
const configFor = (
  deps: RemotePlayDeps,
  play: ReceiverPlay,
  remote: RemoteTarget,
  episodeList: RemotePlayerPresentConfig["episodeList"],
  nextEpisode: RemotePlayerPresentConfig["nextEpisode"],
  segments: RemotePlayerPresentConfig["segments"] = [],
): RemotePlayerPresentConfig => {
  const settings = deps.store.get(effectiveSettingsAtom);
  return buildRemotePlayerConfig({
    item: play.item,
    mediaSource: mediaSourceOf(play),
    targetName: remote.name,
    targetKind: remote.kind,
    audioIndex: play.audioIndex,
    subtitleIndex: play.subtitleIndex,
    episodeList,
    nextEpisode,
    segments,
    tint: null,
    imageHeaders: getJellyfinHeaders(deps.api.basePath),
    settings,
    api: deps.api,
    user: deps.store.get(userAtom),
    t: deps.t,
    bitrateValue: liveTvBitrateRequest(
      play.item,
      bitrateRequestFor(remote, settings?.remotePlaybackQuality),
    ),
  });
};

/** The series around an episode and the list the TV gets of it; null when the series cannot be read. */
const episodeListing = async (
  deps: RemotePlayDeps,
  play: ReceiverPlay,
  settings: Settings | null,
): Promise<{ episodes: SeriesEpisode[]; queue: BoundedQueue } | null> => {
  const seriesId = play.item.SeriesId;
  if (play.item.Type !== "Episode" || !seriesId) return null;
  try {
    const episodes = await seriesEpisodes(deps.api, deps.userId, seriesId);
    const index = episodes.findIndex(({ id }) => id === play.item.Id);
    if (index < 0) return null;
    const queue = boundedEpisodeQueue({
      episodes,
      index,
      startPositionTicks: play.positionTicks,
      autoPlayNextEpisode: settings?.autoPlayNextEpisode ?? false,
      preset: settings?.stillWatchingPreset,
    });
    return { episodes, queue };
  } catch (error) {
    writeErrorLog(
      "The series of the episode sent to the TV could not be read",
      error,
    );
    return null;
  }
};

/**
 * The cap a receiver gets for `quality`: it knows no Auto, so it gets the bitrate measured here, held under a stick's
 * ceiling, and its own ceiling for no cap.
 */
export const receiverBitrateFor = async (
  api: RemotePlayDeps["api"],
  quality: BitrateRequest,
  settings: Settings | null | undefined,
  model: string | null | undefined,
): Promise<number> => {
  const measured = await resolveMaxStreamingBitrate(
    api,
    quality,
    autoBitrateOptions(settings),
  );
  const bitrate =
    quality === AUTO_BITRATE_VALUE ? autoBitrateOn(measured, model) : measured;
  return Math.min(
    bitrate || RECEIVER_UNCAPPED_BITRATE,
    RECEIVER_UNCAPPED_BITRATE,
  );
};

/**
 * The session of `remote` when the target already says it connected, read again at the next session event or at the
 * end of the wait. iOS can tell JS a TV connected before the module holds its session (two SDK listeners, the
 * target's first): the session comes with its "started" (way back of a failed Change, 05/12).
 */
const sessionOnceStarted = async (
  remote: RemoteTarget,
): Promise<RemoteSession | null> => {
  const onRemote = () => {
    const target = remoteTarget();
    return target.state === "connected" && target.target?.id === remote.id;
  };
  if (!onRemote()) return null;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      subscription.remove();
      resolve();
    };
    const subscription = onCastSessionEvent(done);
    const timer = setTimeout(done, CAST_CONNECTED_SESSION_WAIT_MS);
  });
  // Any session event ends the wait: another TV taken meanwhile is not the one this play was for.
  const session = currentRemoteSession();
  const sameTv = (session?.device?.deviceId ?? remote.id) === remote.id;
  return onRemote() && sameTv ? session : null;
};

/**
 * The session to play on `remote`: the current one, or the one a TV that just connected is starting. None when
 * the read throws (Android, once the module lost its React context), which the callers say as develop's send did.
 */
export const remoteSessionFor = async (
  remote: RemoteTarget,
): Promise<RemoteSession | null> => {
  try {
    return currentRemoteSession() ?? (await sessionOnceStarted(remote));
  } catch (error) {
    logAndCaptureError("The remote session could not be read", error);
    return null;
  }
};

/**
 * Plays on the TV through the remote player: the screen opens at once on the neutral (or takes the new play in place
 * when it is up), then the session's engine loads on the TV: a Cast receiver under the account's envelope, at the
 * remote quality's cap, a Play On device through the server, which leaves the quality to it. The TV reports the
 * playback to the server itself: nothing is reported from here. A load the TV
 * does not start is said on the screen, with Play here; only a screen that could not open is the caller's to say.
 * With the iPad's panel closed by hand no screen opens, and what would be said on it is the caller's too.
 */
export const playOnRemote = async (
  // A SyncPlay member's phone plays what the group plays: its failures offer no Play here.
  deps: RemotePlayDeps & { inGroup: () => boolean },
  play: ReceiverPlay,
  remote: RemoteTarget,
  isStale: () => boolean,
): Promise<SendResult> => {
  if (isStale()) return { status: "superseded" };
  const send = ++sends;
  // The screen opens for this session's TV: a switch to another one by the time the load leaves sends nothing.
  const session = await remoteSessionFor(remote);
  if (isStale() || send !== sends) return { status: "superseded" };
  // No session for the TV the press named: nothing opened, the caller says it.
  if (!session) {
    return { status: "failed", message: deps.t("cast.output.failed") };
  }
  // The quality is the session's own receiver's: a press can hold an older render's target (a resume prompt left open
  // while another receiver took the session over).
  const receiver: RemoteTarget = {
    ...remote,
    kind: session.castSessionId === null ? "playon" : "cast",
    id: session.device?.deviceId ?? remote.id,
    name: session.device?.friendlyName ?? remote.name,
  };
  const settings = deps.store.get(effectiveSettingsAtom);
  const quality = liveTvBitrateRequest(
    play.item,
    bitrateRequestFor(receiver, settings?.remotePlaybackQuality),
  );
  let config: RemotePlayerPresentConfig;
  let screenUp: boolean;
  deps.store.set(remotePlayAtom, { play, loaded: false });
  deps.store.set(remoteForeignAtom, null);
  try {
    // An episode's list and what comes after it follow once the series is read.
    config = configFor(deps, play, receiver, [], null);
    const taken = await takeScreen(deps.store, config, send, {
      byItself: true,
      isStale,
    });
    if (taken === "superseded") {
      if (send === sends) forgetRemotePlay(deps.store);
      return { status: "superseded" };
    }
    screenUp = taken === "shown";
  } catch (error) {
    // Refused natively (no remote engine for the session, a player already up), or no config to show: nothing
    // opened, the caller says it.
    logAndCaptureError("The remote player did not open", error);
    if (send === sends) deps.store.set(remotePlayAtom, null);
    // The press went stale while the screen refused to open (another account, another press): nothing to say.
    if (isStale()) return { status: "superseded" };
    return { status: "failed", message: deps.t("cast.output.failed") };
  }
  void followTint(config, send);
  // The list and the segments come to the screen in place, in either order: each update carries what came before.
  let shown = config;
  // Native clears a failure shown and applies the menus again on every update.
  let failureShown = false;
  const showMore = async (more: Partial<RemotePlayerPresentConfig>) => {
    if (isStale() || send !== sends || failureShown) return;
    // The tracks the TV took since the screen opened, not the ones it was sent.
    const held = deps.store.get(remotePlayAtom)?.play;
    const current = held && held.item.Id === play.item.Id ? held : play;
    shown = {
      ...shown,
      ...more,
      tracks: configFor(deps, current, receiver, [], null).tracks,
      tint: shownTint?.send === send ? shownTint.tint : config.tint,
    };
    await updateRemoteScreen(deps.store, shown);
  };
  // Never waited for: the load leaves without them.
  segmentsOf(deps, play.item)
    .then((segments) =>
      segments.length > 0 ? showMore({ segments }) : undefined,
    )
    .catch((error) =>
      writeErrorLog("The remote player's segments could not be shown", error),
    );
  // Read while Auto measures: the screen is up already, the list comes to it in place.
  const listing = episodeListing(deps, play, settings);

  // With no screen to close, nothing else lets go of a send that ends here: held as on its way, it would keep the
  // remote from opening on what the TV plays next.
  const letGoUnshown = () => {
    if (!screenUp && send === sends) deps.store.set(remotePlayAtom, null);
  };
  const failed = async (message: string): Promise<SendResult> => {
    if (!screenUp) {
      letGoUnshown();
      return { status: "failed", message, noScreen: true };
    }
    if (send === sends) {
      failureShown = true;
      await showRemotePlayerFailure({ message, canPlayHere: !deps.inGroup() });
    }
    return { status: "notStarted", message };
  };
  try {
    const bitrate =
      receiver.kind === "playon"
        ? undefined
        : await receiverBitrateFor(
            deps.api,
            quality,
            settings,
            session.device?.modelName,
          );
    // A press made meanwhile owns the screen now, or another TV took the session: this one sends nothing.
    const superseded = () =>
      isStale() || send !== sends || currentRemoteSession()?.id !== session.id;
    // Overtaken by what does not take the screen (a play chosen that sends nothing to the TV, another TV): the screen
    // this send holds shows an item the TV never got, so it goes with the play. A newer send keeps it. With no screen
    // to close, nothing else lets go of the play either.
    const giveUp = async (): Promise<SendResult> => {
      if (send === sends) {
        forgetRemotePlay(deps.store);
        if (screenUp) await dismissNativePlayer();
      }
      return { status: "superseded" };
    };
    if (superseded()) return giveUp();
    const listed = await listing;
    if (superseded()) return giveUp();
    if (listed) {
      const nextUp = listed.episodes.find(
        ({ id }) => id === listed.queue.nextUpId,
      );
      await showMore({
        episodeList: remoteEpisodeList(
          deps.api,
          listed.episodes,
          play.item.Id ?? "",
        ),
        nextEpisode: remoteNextUp(deps.api, nextUp),
      });
      if (superseded()) return giveUp();
    }
    // The session's TV, with its id: a name the receiver cleans to nothing goes with the end of it, as the stop
    // reporter and the music casts name the TV, and a press can hold an older render's target.
    const receiverName = receiverNameFor({
      friendlyName: receiver.name,
      deviceId: receiver.id,
    });
    const sent = toReceiverRequest({
      items: [play.item],
      startPositionTicks: play.positionTicks,
      mediaSourceId: play.mediaSourceId,
      audioStreamIndex: play.audioIndex,
      subtitleStreamIndex: play.subtitleIndex,
    });
    const items: ReceiverPlayItem[] =
      listed?.queue.items ??
      sent.items.map((item) => ({
        id: item.Id ?? "",
        name: item.Name ?? undefined,
        // An episode alone goes without its type: the receiver would unfold a typed one into its whole series.
        ...(item.Type && item.Type !== "Episode" ? { type: item.Type } : {}),
        mediaType: item.MediaType ?? undefined,
        isFolder: item.IsFolder ?? false,
      }));
    const request: ReceiverPlayRequest = {
      items,
      startPositionTicks: sent.startPositionTicks,
      mediaSourceId: sent.mediaSourceId,
      audioStreamIndex: sent.audioStreamIndex,
      subtitleStreamIndex: sent.subtitleStreamIndex,
    };
    // A music cast still waiting on the TV would stop this load when its wait runs out, and its PlayNow, still out,
    // could land after it.
    await takeReceiverTurn(session.id);
    if (superseded()) return giveUp();
    const result = await loadOnReceiver(
      {
        serverAddress: deps.api.basePath,
        accessToken: deps.api.accessToken,
        userId: deps.userId,
        ...(receiverName ? { receiverName } : {}),
        ...(receiver.id ? { receiverId: receiver.id } : {}),
        ...(bitrate === undefined ? {} : { maxBitrate: bitrate }),
      },
      request,
      session.castSessionId,
    );
    // Another session took the TV between the check above and the native load: nothing went, as if seen here.
    if (
      result.outcome === "notSent" &&
      result.error === CAST_OTHER_SESSION_ERROR_CODE
    )
      return giveUp();
    const message = notStartedMessage(deps, result, receiver);
    if (message) {
      writeErrorLog("The TV did not start the remote play", result);
      return failed(message);
    }
    if (result.outcome !== "loaded") {
      letGoUnshown();
      return { status: "superseded" };
    }
    // A press asked for the panel meanwhile, and left the screen to this send.
    if (
      !screenUp &&
      send === sends &&
      deps.store.get(playerPanelPinnedAtom) &&
      !isNativePlayerPresented()
    ) {
      try {
        const asShown = {
          ...shown,
          tint: shownTint?.send === send ? shownTint.tint : config.tint,
        };
        screenUp = (await takeScreen(deps.store, asShown, send)) === "shown";
      } catch (error) {
        // The TV plays all the same: the mini player opens it.
        logAndCaptureError("The remote player did not open", error);
      }
    }
    if (send === sends) {
      deps.store.set(remotePlayAtom, {
        play,
        loaded: true,
        ...(screenUp ? {} : { noScreen: true }),
        list: {
          itemIds: items.map(({ id }) => id),
          nextUpId: listed?.queue.nextUpId ?? null,
        },
      });
    }
    return { status: "loaded" };
  } catch (error) {
    logAndCaptureError("The remote play failed", error);
    return failed(
      notStartedMessage(deps, { outcome: "failed" }, receiver) ??
        deps.t("cast.output.failed"),
    );
  }
};

/**
 * The TV went on to `itemId`, another episode of the list the phone sent: the screen shows it in place, its tracks the
 * TV's, its next episode still what comes after the list, the tint shown kept until the new one is read. Nothing goes
 * to the TV. A send made meanwhile owns the screen.
 */
export const followOnRemote = async (
  deps: RemotePlayDeps,
  itemId: string,
  remote: RemoteTarget,
  state: RemotePlaybackState,
): Promise<void> => {
  const list = deps.store.get(remotePlayAtom)?.list;
  if (!list) return;
  // The tint the screen shows, when the newest send faded it in: carried, or the screen would go back to the neutral.
  const shown = shownTint?.send === sends ? shownTint.tint : null;
  const send = ++sends;
  if (shown) shownTint = { send, tint: shown };
  const { data: item } = await getLibraryApi(deps.api).getItem({
    itemId,
    userId: deps.userId,
  });
  const episodes = item.SeriesId
    ? await seriesEpisodes(deps.api, deps.userId, item.SeriesId).catch(
        (error) => {
          writeErrorLog("The series the TV plays could not be read", error);
          return [];
        },
      )
    : [];
  if (send !== sends) return;
  const play: ReceiverPlay = {
    item,
    positionTicks: secondsToTicks(state.positionSec),
    mediaSourceId: item.MediaSources?.[0]?.Id ?? undefined,
    audioIndex: state.audioIndex >= 0 ? state.audioIndex : undefined,
    subtitleIndex: state.subtitleIndex,
  };
  const config = configFor(
    deps,
    play,
    remote,
    remoteEpisodeList(deps.api, episodes, itemId),
    remoteNextUp(
      deps.api,
      episodes.find(({ id }) => id === list.nextUpId),
    ),
  );
  deps.store.set(remotePlayAtom, { play, loaded: true, list });
  await updateRemoteScreen(deps.store, {
    ...config,
    tint: shown ?? config.tint,
  });
  void followTint(config, send);
  showSegmentsLater(deps, config, play, remote, send);
};

/**
 * Shows an item of this server the TV plays, whoever sent it: the TV's list when the item is in it (the item alone
 * otherwise), what comes after its last item, the TV's tracks. In place when the screen is up, the tint shown kept
 * until the new one is read; opened on the neutral when it is not. A press after it goes under this phone's account.
 * Refused natively, the error is the caller's.
 */
export const showRemoteItem = async (
  deps: RemotePlayDeps,
  item: BaseItemDto,
  remote: RemoteTarget,
  state: RemotePlaybackState,
): Promise<void> => {
  const itemId = item.Id;
  if (!itemId) return;
  const shown = shownTint?.send === sends ? shownTint.tint : null;
  const send = ++sends;
  if (shown) shownTint = { send, tint: shown };
  const itemIds = state.queueItemIds.includes(itemId)
    ? [...state.queueItemIds]
    : [itemId];
  const episodes = item.SeriesId
    ? await seriesEpisodes(
        deps.api,
        deps.userId,
        item.SeriesId,
        // A press waits for the screen, which opens without the list then.
        RECEIVER_ITEM_LOOKUP_TIMEOUT_MS,
      ).catch((error) => {
        writeErrorLog("The series the TV plays could not be read", error);
        return [];
      })
    : [];
  if (send !== sends) return;
  const nextUp = episodeAfter(episodes, itemIds.at(-1) ?? null);
  const play: ReceiverPlay = {
    item,
    positionTicks: secondsToTicks(state.positionSec),
    mediaSourceId: item.MediaSources?.[0]?.Id ?? undefined,
    audioIndex: state.audioIndex >= 0 ? state.audioIndex : undefined,
    subtitleIndex: state.subtitleIndex,
  };
  const config = configFor(
    deps,
    play,
    remote,
    remoteEpisodeList(deps.api, episodes, itemId),
    remoteNextUp(deps.api, nextUp ?? undefined),
  );
  const inPlace = { ...config, tint: shown ?? config.tint };
  if ((await takeScreen(deps.store, config, send, { inPlace })) !== "shown")
    return;
  // Set once the screen took it: a refusal leaves what the store said.
  if (send !== sends) return;
  deps.store.set(remoteForeignAtom, null);
  deps.store.set(remotePlayAtom, {
    play,
    loaded: true,
    list: { itemIds, nextUpId: nextUp?.id ?? null },
  });
  void followTint(config, send);
  showSegmentsLater(deps, config, play, remote, send);
};

/**
 * Shows media this server does not know on the reduced player: the Cast status's title and image, the transport and
 * the TV. Nothing for Play here to continue, so no play is held. An item the server could not be asked about shows
 * the same way, `unread`, until it is read. Refused natively, the error is the caller's.
 */
export const showForeignOnRemote = async (
  deps: RemotePlayDeps,
  media: {
    itemId: string | null;
    title: string | null;
    imageUrl: string | null;
    unread?: boolean;
  },
  remote: RemoteTarget,
): Promise<void> => {
  const send = ++sends;
  const config = buildReducedRemotePlayerConfig({
    title: media.title,
    imageUrl: media.imageUrl,
    targetName: remote.name,
    settings: deps.store.get(effectiveSettingsAtom),
    t: deps.t,
  });
  if ((await takeScreen(deps.store, config, send)) !== "shown") return;
  if (send !== sends) return;
  deps.store.set(remotePlayAtom, null);
  deps.store.set(remoteForeignAtom, media);
  void followTint(config, send);
};
