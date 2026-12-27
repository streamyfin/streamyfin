import {
  type RemoteTarget,
  remotePlayback,
} from "@/modules/mpv-player/src/cast";
import type { RemotePlaybackState } from "@/modules/mpv-player/src/cast/Cast.types";
import { audioSession } from "@/services/audio/AudioSession";
import { userAtom } from "@/utils/atoms/api";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import {
  type RemotePlayDeps,
  remoteSendMark,
  showForeignOnRemote,
  showRemoteItem,
} from "./playOnRemote";
import { type RemoteItem, resolveRemoteItem } from "./resolveRemoteItem";

/**
 * `moved`: the TV went on to another item while the server answered. `sending`: a send of this phone owns the
 * screen; it presents its own once the TV takes it, and showing anything over it would supersede it. `superseded`:
 * the screen closed, or a send of this phone took it, while the server answered. `otherAccount`: the app signed out,
 * or in elsewhere, while the server answered.
 */
export type ShownRemoteItem =
  | RemoteItem["kind"]
  | "moved"
  | "sending"
  | "superseded"
  | "otherAccount";

const sending = (deps: RemotePlayDeps) =>
  deps.store.get(remotePlayAtom)?.loaded === false;

/** The TV plays the app's own music or book, which the audio screen shows. */
const sessionPlaysThere = () => {
  const { output, live } = audioSession.getSnapshot();
  return output !== "phone" && live;
};

/**
 * Shows what the TV plays at `state`, whoever sent it: the full player for an item this account's server returns,
 * the reduced one for media it does not know or could not be asked about, `onMusic` for audio, nothing when nothing is
 * loaded. Music a Play On device plays on its own is not in the app's music player: it shows as a video does. Refused
 * natively, the error is the caller's.
 */
export const showWhatTheTvPlays = async (
  deps: RemotePlayDeps & { onMusic: () => void | Promise<void> },
  remote: RemoteTarget,
  state: RemotePlaybackState,
): Promise<ShownRemoteItem> => {
  const mark = remoteSendMark();
  // By the server's id, not the api: its address may change between home and away.
  const serverId = deps.store.get(userAtom)?.ServerId;
  const resolved = await resolveRemoteItem(deps, state);
  const now = deps.store.get(userAtom);
  if (now?.Id !== deps.userId || now.ServerId !== serverId)
    return "otherAccount";
  if (remotePlayback().itemId !== state.itemId) return "moved";
  if (sending(deps)) return "sending";
  if (remoteSendMark() !== mark) return "superseded";
  switch (resolved.kind) {
    case "known":
      // Read again: the TV's list and tracks may have moved while the server answered.
      await showRemoteItem(deps, resolved.item, remote, remotePlayback());
      break;
    case "foreign":
    case "unread":
      await showForeignOnRemote(
        deps,
        {
          itemId: resolved.itemId,
          title: resolved.title,
          imageUrl: resolved.imageUrl,
          ...(resolved.kind === "unread" ? { unread: true } : {}),
        },
        remote,
      );
      break;
    case "music":
      if (remote.kind === "playon" && !sessionPlaysThere()) {
        await showRemoteItem(deps, resolved.item, remote, remotePlayback());
        return "known";
      }
      await deps.onMusic();
      break;
  }
  return resolved.kind;
};

/** Remote in the output sheet: the screen on what the TV plays, the app's music player for audio. */
export const openRemotePlayer = async (
  deps: RemotePlayDeps & { openMusicPlayer: () => void },
  remote: RemoteTarget,
): Promise<ShownRemoteItem> => {
  if (sending(deps)) return "sending";
  const show = { ...deps, onMusic: deps.openMusicPlayer };
  const shown = await showWhatTheTvPlays(show, remote, remotePlayback());
  // Asked once more on where the TV is now, the press shows that rather than nothing.
  return shown === "moved"
    ? showWhatTheTvPlays(show, remote, remotePlayback())
    : shown;
};
