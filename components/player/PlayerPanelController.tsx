import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useMiniPlayerSource } from "@/hooks/useMiniPlayerSource";
import {
  dismissNativePlayer,
  isNativePlayerPresented,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  audioPanelUpAtom,
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
  playerPanelShownAtom,
} from "@/utils/atoms/playerPanel";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import type { MiniPlayerKind } from "@/utils/miniPlayer/miniPlayerSource";
import { closeAudioScreen } from "@/utils/player/closeAudioScreen";
import { openPlayerScreen } from "@/utils/player/openPlayerScreen";
import { usePlayerPanelFits } from "@/utils/player/playerPanel";

/**
 * Opens and puts away the player's panel of a couched iPad when nobody presses
 * anything: what starts playing opens it unless the user closed it, a window
 * that no longer fits it puts it away, and one that fits it again brings it
 * back. Mounted once, at the root, off TV; renders nothing.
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

  /** What the window that got too narrow put away, and the end of its closing. */
  const putAway = useRef<{
    kind: MiniPlayerKind | null;
    gone: Promise<void>;
  } | null>(null);

  // First: what opens below reads whether the panel fits.
  useEffect(() => {
    store.set(playerPanelFitsAtom, fits);
    if (fits) {
      const away = putAway.current;
      putAway.current = null;
      if (!away) return;
      void away.gone.then(() => {
        const { kind, open } = latest.current;
        if (kind && kind === away.kind && store.get(playerPanelFitsAtom))
          open(kind);
      });
      return;
    }
    const shown = store.get(playerPanelShownAtom);
    // Full screen stays through a rotation; closed upright, it comes back as a panel too.
    if (!shown && !store.get(playerPanelExpandedAtom)) return;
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

  // A film opens its remote as it is sent: only what this device plays starts here.
  const before = useRef<MiniPlayerKind | null>(null);
  useEffect(() => {
    const starts = before.current === null;
    before.current = kind;
    if (!starts || !kind || kind === "remoteVideo") return;
    if (store.get(playerPanelFitsAtom)) latest.current.open(kind);
  }, [kind, store]);

  return null;
}
