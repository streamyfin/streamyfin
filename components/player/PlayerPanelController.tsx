import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useMiniPlayerSource } from "@/hooks/useMiniPlayerSource";
import { remotePlayback } from "@/modules/mpv-player/src/cast";
import {
  dismissNativePlayer,
  isNativePlayerPresented,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { audioSession } from "@/services/audio/AudioSession";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  audioPanelUpAtom,
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
  playerPanelShownAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import type { MiniPlayerKind } from "@/utils/miniPlayer/miniPlayerSource";
import {
  closeAudioScreen,
  closeRemotePanel,
} from "@/utils/player/closeAudioScreen";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import {
  type PlayerScreenPlace,
  usePlayerPanelFits,
} from "@/utils/player/playerPanel";
import { moveRemoteScreen } from "@/utils/remotePlayer/remotePlayerScreen";

const subscribeSession = (listener: () => void) =>
  audioSession.subscribe(listener);
/** Not the queue kept from before, which plays nothing yet. */
const playsHere = () => {
  const { live, output } = audioSession.getSnapshot();
  return live && output === "phone";
};

/**
 * Opens and puts away the player's panel of a couched iPad when nobody presses
 * anything: what starts playing opens it unless the user closed it, a window
 * that no longer fits it puts it away, or full screen when it offers the next
 * episode, and one that fits it again brings it back. Mounted once, at the
 * root, off TV; renders nothing.
 */
export function PlayerPanelController() {
  const store = useStore();
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  const userId = useAtomValue(userAtom)?.Id;
  const fits = usePlayerPanelFits();
  const source = useMiniPlayerSource();
  // Nothing opens without an account: what the bar kept counts once it is there.
  const kind = api && userId ? (source?.kind ?? null) : null;

  const open = (shown: MiniPlayerKind) => {
    if (!api || !userId) return;
    if (!store.get(playerPanelPinnedAtom) || isNativePlayerPresented()) return;
    openPlayerScreen({ api, userId, store, t }, { shown }).catch((error) =>
      logAndCaptureError("The player's panel failed to open", error),
    );
  };
  const latest = useRef({ kind, open });
  latest.current = { kind, open };

  /** What the window that got too narrow put away, or full screen, and the end of its move. */
  const putAway = useRef<{
    kind: MiniPlayerKind | null;
    gone: Promise<void>;
    fullScreen?: true;
  } | null>(null);

  // First: what opens below reads whether the panel fits.
  useEffect(() => {
    const moveRemote = (place: PlayerScreenPlace) =>
      moveRemoteScreen(store, place).catch((error) =>
        logAndCaptureError("The remote player did not move", error),
      );
    store.set(playerPanelFitsAtom, fits);
    if (fits) {
      const away = putAway.current;
      putAway.current = null;
      if (!away) return;
      void away.gone.then(() => {
        if (!store.get(playerPanelFitsAtom)) return;
        // Still up: back to the panel, as the rotation alone took it out.
        if (away.fullScreen && store.get(playerPanelExpandedAtom))
          return moveRemote("panel");
        const { kind, open } = latest.current;
        if (kind && kind === away.kind) open(kind);
      });
      return;
    }
    const shown = store.get(playerPanelShownAtom);
    // Full screen stays through a rotation; closed upright, it comes back as a panel too.
    if (!shown && !store.get(playerPanelExpandedAtom)) return;
    // The remote alone offers the next episode once the TV is done: closed, the offer would be lost.
    if (
      store.get(remotePanelUpAtom) &&
      remotePlayback().phase === "ended" &&
      store.get(remotePlayAtom)?.list?.nextUpId
    ) {
      putAway.current = {
        kind: "remoteVideo",
        gone: moveRemote("fullScreen"),
        fullScreen: true,
      };
      return;
    }
    // The remote's own, not the bar's: between two films the bar has nothing to show, or the music kept from before.
    const kind = store.get(audioPlayerOpenAtom)
      ? latest.current.kind
      : "remoteVideo";
    const close = async () => {
      if (!shown) return;
      if (store.get(audioPanelUpAtom)) await closeAudioScreen(store);
      else await dismissNativePlayer();
    };
    putAway.current = {
      kind,
      gone: close().catch((error) =>
        writeErrorLog("The player's panel did not close", error),
      ),
    };
  }, [fits, store]);

  const startsHere = useSyncExternalStore(subscribeSession, playsHere);
  // A film opens its remote as it is sent: only what this device plays starts here. A film played here stops the
  // music or the book and leaves it in the bar: it starts again without the bar having been empty.
  const before = useRef<{ kind: MiniPlayerKind | null; startsHere: boolean }>({
    kind: null,
    startsHere: false,
  });
  useEffect(() => {
    const was = before.current;
    before.current = { kind, startsHere };
    if (!kind || kind === "remoteVideo") return;
    const startsAgain =
      startsHere &&
      !was.startsHere &&
      // Up already, or the remote's panel, which makes way below.
      !store.get(audioPlayerOpenAtom) &&
      !store.get(remotePanelUpAtom);
    if (was.kind !== null && !startsAgain) return;
    if (store.get(playerPanelFitsAtom)) latest.current.open(kind);
  }, [kind, startsHere, store]);

  // The remote's panel leaves the page free, and hides the mini player: what starts on this device takes its place. A
  // queue sent to the TV closes it itself (SessionMusicPlayerProvider).
  useEffect(() => {
    if (!startsHere || !kind || kind === "remoteVideo") return;
    if (!store.get(remotePanelUpAtom)) return;
    void closeRemotePanel(store).then(() => {
      const { kind, open } = latest.current;
      if (kind && kind !== "remoteVideo") open(kind);
    });
  }, [startsHere, kind, store]);

  return null;
}
