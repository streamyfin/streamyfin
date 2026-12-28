import { type RemoteTarget, remoteTarget } from "@/modules/mpv-player/src/cast";
import { audioSession } from "@/services/audio/AudioSession";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
} from "@/utils/atoms/playerPanel";
import type { MiniPlayerKind } from "@/utils/miniPlayer/miniPlayerSource";
import { closeAudioScreen } from "@/utils/player/closeAudioScreen";
import {
  openRemotePlayer,
  type ShownRemoteItem,
} from "@/utils/remotePlayer/openRemotePlayer";
import type { RemotePlayDeps } from "@/utils/remotePlayer/playOnRemote";

export type PlayerScreenRequest =
  /** A press on the mini player: what it shows. */
  | { shown: MiniPlayerKind }
  /** Remote: what this TV plays. */
  | { tv: RemoteTarget };

export type OpenedPlayerScreen = "audio" | ShownRemoteItem;

/** The screen of what the phone's players hold, music or a book. */
const openAudio = ({ store }: Pick<RemotePlayDeps, "store">) => {
  store.set(audioPlayerOpenAtom, true);
  return "audio" as const;
};

const openWhatTheTvPlays = async (
  deps: RemotePlayDeps,
  tv: RemoteTarget,
): Promise<OpenedPlayerScreen> => {
  const { output, live } = audioSession.getSnapshot();
  // The session's own: no need to ask the server what it is.
  if (output === "cast" && live) return openAudio(deps);
  await closeAudioScreen(deps.store);
  return openRemotePlayer(
    { ...deps, openMusicPlayer: () => void openAudio(deps) },
    tv,
  );
};

/**
 * Opens a player's screen, the only place that does: the audio screen, or the
 * remote of what the TV plays. A refusal of the remote is the caller's. Asked
 * by a press, it brings back a panel closed by hand.
 */
export const openPlayerScreen = async (
  deps: RemotePlayDeps,
  request: PlayerScreenRequest,
): Promise<OpenedPlayerScreen> => {
  if (deps.store.get(playerPanelFitsAtom))
    deps.store.set(playerPanelPinnedAtom, true);
  if ("tv" in request) return openWhatTheTvPlays(deps, request.tv);
  if (request.shown !== "remoteVideo") return openAudio(deps);
  const { target } = remoteTarget();
  return target?.kind === "cast" ? openWhatTheTvPlays(deps, target) : "nothing";
};
