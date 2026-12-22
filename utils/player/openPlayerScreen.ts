import { dismissAudioPlayer } from "@/modules/mpv-player/src/AudioPlayerPresentation";
import { type RemoteTarget, remoteTarget } from "@/modules/mpv-player/src/cast";
import { audioSession } from "@/services/audio/AudioSession";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import type { MiniPlayerKind } from "@/utils/miniPlayer/miniPlayerSource";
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

export type OpenedPlayerScreen = "audio" | "book" | ShownRemoteItem;

export type PlayerScreenDeps = RemotePlayDeps & {
  router: { push: (href: "/(auth)/audiobook-player") => void };
};

/** The screen of what the audio session holds: a book still has its own. */
const openAudio = (
  { store, router }: PlayerScreenDeps,
  isBook: boolean,
): OpenedPlayerScreen => {
  if (isBook) {
    router.push("/(auth)/audiobook-player");
    return "book";
  }
  store.set(audioPlayerOpenAtom, true);
  return "audio";
};

const openWhatTheTvPlays = async (
  deps: PlayerScreenDeps,
  tv: RemoteTarget,
): Promise<OpenedPlayerScreen> => {
  const { kind, output, live } = audioSession.getSnapshot();
  const isBook = kind === "book";
  // The session's own: no need to ask the server what it is.
  if (output === "cast" && live) return openAudio(deps, isBook);
  // One native screen at a time: the remote is refused until this one is gone.
  if (deps.store.get(audioPlayerOpenAtom)) {
    deps.store.set(audioPlayerOpenAtom, false);
    await dismissAudioPlayer();
  }
  return openRemotePlayer(
    { ...deps, openMusicPlayer: () => void openAudio(deps, isBook) },
    tv,
  );
};

/**
 * Opens a player's screen, the only place that does: the audio screen, a book's,
 * or the remote of what the TV plays. A refusal of the remote is the caller's.
 */
export const openPlayerScreen = async (
  deps: PlayerScreenDeps,
  request: PlayerScreenRequest,
): Promise<OpenedPlayerScreen> => {
  if ("tv" in request) return openWhatTheTvPlays(deps, request.tv);
  if (request.shown !== "remoteVideo")
    return openAudio(deps, request.shown === "book");
  const { target } = remoteTarget();
  return target?.kind === "cast" ? openWhatTheTvPlays(deps, target) : "nothing";
};
