import type { Api } from "@jellyfin/sdk";
import type { TFunction } from "i18next";
import type { createStore } from "jotai";
import {
  currentCastSession,
  type RemotePlaybackState,
  type RemoteTarget,
  reloadOnReceiver,
  setRemoteAudioTrack,
  setRemoteSubtitleTrack,
} from "@/modules/mpv-player/src/cast";
import type { ReceiverServerRecord } from "@/modules/mpv-player/src/cast/Cast.types";
import {
  nativePlayerShowNotice,
  updateNativePlayerTrackMenus,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import { showRemotePlayerFailure } from "@/modules/mpv-player/src/RemotePlayerPresentation";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import {
  effectiveSettingsAtom,
  pluginSettingsAtom,
  type Settings,
} from "@/utils/atoms/settings";
import {
  type BitrateRequest,
  fromNativeQualityIndex,
  liveTvBitrateRequest,
  PLAYBACK_BITRATES,
  toBitrateRequest,
} from "@/utils/bitrate";
import {
  bitrateRequestFor,
  NO_REMOTE_QUALITY,
  setTargetQuality,
} from "@/utils/cast/remoteQuality";
import { writeErrorLog } from "@/utils/log";
import type { ReceiverPlay } from "@/utils/remotePlayer/playOnRemote";
import { rememberSeriesTrackFromRow } from "@/utils/seriesTrackMemory";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import {
  buildRemoteTrackMenus,
  mediaSourceOf,
} from "./buildRemotePlayerConfig";
import { notStartedMessage, receiverBitrateFor } from "./playOnRemote";
import {
  evaluateRemoteAutoSubtitle,
  INITIAL_REMOTE_AUTO_SUBTITLE,
  type RemoteAutoSubtitle,
} from "./remoteAutoSubtitle";

export interface RemoteTrackDeps {
  store: Pick<ReturnType<typeof createStore>, "get" | "set">;
  t: TFunction;
}

/** The quality the TV plays `play` at on `remote`, as its menu marks it. */
const qualityOn = (
  play: ReceiverPlay,
  remote: RemoteTarget | null,
  settings: Settings | null | undefined,
): BitrateRequest | undefined =>
  remote
    ? liveTvBitrateRequest(
        play.item,
        bitrateRequestFor(remote, settings?.remotePlaybackQuality),
      )
    : undefined;

/** The remote screen's rows for `play`, `quality` marked. */
const showMenus = async (
  deps: RemoteTrackDeps,
  play: ReceiverPlay,
  quality: BitrateRequest | undefined,
): Promise<void> => {
  const mediaSource = mediaSourceOf(play);
  if (!mediaSource) return;
  await updateNativePlayerTrackMenus(
    buildRemoteTrackMenus({
      mediaSource,
      audioIndex: play.audioIndex,
      subtitleIndex: play.subtitleIndex,
      bitrateValue: quality,
      t: deps.t,
    }),
  );
};

/**
 * A track chosen in the remote player's menus: its Jellyfin index goes to the TV, and the choice is remembered for the
 * series, as the local player does. The row is checked once the TV reports it (`followRemoteTracks`).
 */
export const chooseRemoteTrack = async (
  deps: RemoteTrackDeps,
  kind: "audio" | "subtitle",
  index: number,
): Promise<void> => {
  // Read before the command: another item can replace the held play while it runs.
  const play = deps.store.get(remotePlayAtom)?.play;
  const settings = deps.store.get(effectiveSettingsAtom);
  if (kind === "audio") await setRemoteAudioTrack(index);
  else await setRemoteSubtitleTrack(index);

  if (!play) return;
  const stream = mediaSourceOf(play)?.MediaStreams?.find(
    (s) => s.Index === index,
  );
  rememberSeriesTrackFromRow({
    item: play.item,
    kind,
    row:
      kind === "subtitle" && index === SUBTITLES_OFF
        ? { kind: "off" }
        : { kind: "server", language: stream?.Language ?? undefined },
    settings,
  });
};

/**
 * The tracks the TV reports for the item the screen shows: the held play takes them (Play here goes on with them) and
 * the menus check them. An unknown audio track (-1) keeps the one shown.
 */
export const followRemoteTracks = async (
  deps: RemoteTrackDeps,
  state: RemotePlaybackState,
  remote: RemoteTarget | null,
): Promise<void> => {
  const held = deps.store.get(remotePlayAtom);
  if (!held?.loaded || !state.itemId || state.itemId !== held.play.item.Id)
    return;
  const audioIndex =
    state.audioIndex >= 0 ? state.audioIndex : held.play.audioIndex;
  const { subtitleIndex } = state;
  if (
    audioIndex === held.play.audioIndex &&
    subtitleIndex === held.play.subtitleIndex
  )
    return;
  const play = { ...held.play, audioIndex, subtitleIndex };
  deps.store.set(remotePlayAtom, { ...held, play });
  await showMenus(
    deps,
    play,
    qualityOn(play, remote, deps.store.get(effectiveSettingsAtom)),
  );
};

/** Counts quality changes, so a pick made while Auto measured wins over Auto's late answer. */
let qualityChanges = 0;
// A queued pick can fail after the TV has already loaded the one ahead of it.
let lastAppliedChange = 0;

/**
 * The TV plays the item again where it is under the new cap. Remember and mark the quality once the TV takes it.
 */
export const changeRemoteQuality = async (
  deps: RemoteTrackDeps & {
    api: Api;
    server: Omit<ReceiverServerRecord, "maxBitrate">;
    updateSettings: (update: Partial<Settings>) => void;
  },
  remote: RemoteTarget,
  nativeIndex: number,
): Promise<void> => {
  // The admin's lock holds on the TV too, as the settings screen keeps it.
  if (deps.store.get(pluginSettingsAtom)?.remotePlaybackQuality?.locked) return;
  const change = ++qualityChanges;
  const requested = fromNativeQualityIndex(nativeIndex);
  const settings = deps.store.get(effectiveSettingsAtom);
  const play = deps.store.get(remotePlayAtom)?.play;
  const quality = play ? liveTvBitrateRequest(play.item, requested) : requested;
  const session = currentCastSession();
  const maxBitrate = await receiverBitrateFor(
    deps.api,
    quality,
    settings,
    session?.device?.modelName,
  );
  // Auto measures for seconds: a later pick, a closed screen, another item or another TV by then sends nothing.
  const leftItem = () =>
    deps.store.get(remotePlayAtom)?.play.item.Id !== play?.item.Id ||
    currentCastSession()?.id !== session?.id;
  if (change !== qualityChanges || leftItem()) return;
  const reloaded = await reloadOnReceiver({ ...deps.server, maxBitrate });
  if (leftItem() || reloaded.outcome === "superseded") return;
  if (reloaded.outcome !== "loaded") {
    if (change !== qualityChanges) return;
    writeErrorLog("The TV did not apply the selected quality", reloaded);
    const message = notStartedMessage(deps, reloaded);
    if (message) await showRemotePlayerFailure({ message, canPlayHere: true });
    return;
  }

  if (change < lastAppliedChange) return;
  lastAppliedChange = change;
  const key = PLAYBACK_BITRATES.find(
    (bitrate) => toBitrateRequest(bitrate) === requested,
  )?.key;
  const remotePlaybackQuality = setTargetQuality(
    deps.store.get(effectiveSettingsAtom)?.remotePlaybackQuality ??
      NO_REMOTE_QUALITY,
    remote.id,
    key,
  );
  deps.updateSettings({ remotePlaybackQuality });
  const shown = deps.store.get(remotePlayAtom)?.play;
  if (shown) await showMenus(deps, shown, quality);
};

const TRACK_TAKING_PHASES: ReadonlySet<RemotePlaybackState["phase"]> = new Set([
  "loading",
  "playing",
  "paused",
]);

/** The receiver has a stream to put a track on. Stopped, ended or between items, native drops a track change. */
export const tvTakesTracks = (phase: RemotePlaybackState["phase"]): boolean =>
  TRACK_TAKING_PHASES.has(phase);

/**
 * The TV plays or pauses `itemId`. Loading is not enough here: a stopped item played again reloads while the receiver
 * is still idle, and native drops a track asked for then (review of #2646).
 */
export const tvPlaysItem = (
  playback: RemotePlaybackState,
  itemId: string | null | undefined,
): boolean =>
  (playback.phase === "playing" || playback.phase === "paused") &&
  playback.itemId !== null &&
  playback.itemId === itemId;

/**
 * Subtitles while the TV is muted, as the local players turn them on: the policy sees the TV's mute and the play the
 * screen holds, and its choice goes to the TV. Called on a mute change, on each write of the held play and when the TV
 * starts taking tracks, never on another status: a track just asked for is still reported off for a moment. `policy`
 * keeps the state between calls.
 */
export const followRemoteMute = async (
  deps: RemoteTrackDeps,
  policy: { current: RemoteAutoSubtitle },
  remote: RemoteTarget | null,
  muted: boolean,
  playback: RemotePlaybackState,
): Promise<void> => {
  const held = deps.store.get(remotePlayAtom);
  if (!held) {
    policy.current = INITIAL_REMOTE_AUTO_SUBTITLE;
    return;
  }
  // A send in flight holds the phone's tracks, not the TV's; without a TV there is nothing to send to.
  if (!held.loaded || !remote) return;
  // A track the TV drops would stay awaited for good and hold off every later mute (review of #2641): the policy
  // sees this mute once the TV can take a track, the caller calling again then.
  if (!tvTakesTracks(playback.phase)) return;
  // The TV on another item than the held one (the screen not following it yet): the held play's tracks are not that
  // item's. That item's play, once written, runs the policy (review of #2646).
  if (playback.itemId !== held.play.item.Id) return;
  const { next, action } = evaluateRemoteAutoSubtitle(policy.current, {
    muted,
    play: held.play,
    settings: deps.store.get(effectiveSettingsAtom),
  });
  policy.current = next;
  // No series memory here: a track turned on for the mute is not the user's choice.
  if (action.kind === "apply") {
    await setRemoteSubtitleTrack(action.index);
    await nativePlayerShowNotice(deps.t("player.auto_subtitles_enabled"));
  } else if (action.kind === "revert") {
    await setRemoteSubtitleTrack(SUBTITLES_OFF);
  } else if (action.kind === "notice") {
    await nativePlayerShowNotice(
      action.reason === "restart-required"
        ? deps.t("player.auto_subtitles_restart_required")
        : deps.t("player.auto_subtitles_none"),
    );
  }
};
