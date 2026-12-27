import { atom } from "jotai";
import { PLAYER_PANEL_PINNED_KEY } from "@/constants/PlayerPanel";
import type { NativePlayerDismissReason } from "@/modules/mpv-player/src/NativePlayerPresentation.types";
import { storage } from "@/utils/mmkv";
import { opensByItself } from "@/utils/player/playerPanel";

/** Null until this run writes it: storage says it then. */
const pinnedThisRunAtom = atom<boolean | null>(null);

/**
 * The user's last word on the panel: closed by hand, it stays closed until a
 * press opens a player's screen. Kept on the device; not a setting of the app.
 */
export const playerPanelPinnedAtom = atom(
  (get) =>
    get(pinnedThisRunAtom) ??
    storage.getBoolean(PLAYER_PANEL_PINNED_KEY) ??
    true,
  (_get, set, pinned: boolean) => {
    storage.set(PLAYER_PANEL_PINNED_KEY, pinned);
    set(pinnedThisRunAtom, pinned);
  },
);

/** The window fits a panel. Written by PlayerPanelController alone, for what reads the store outside React. */
export const playerPanelFitsAtom = atom(false);

/** Full screen was asked from the panel: it stays full screen until its chevron asks for the panel back. */
export const playerPanelExpandedAtom = atom(false);

export const audioPanelUpAtom = atom(false);
export const remotePanelUpAtom = atom(false);

/** A player's screen stands as a panel now: the page gives it its right. */
export const playerPanelShownAtom = atom(
  (get) => get(audioPanelUpAtom) || get(remotePanelUpAtom),
);

/** Native closed a player's screen: by hand from the panel, it is the user's last word on it. */
export const playerScreenClosedAtom = atom(
  null,
  (get, set, reason: NativePlayerDismissReason) => {
    if (reason === "closeButton" && get(playerPanelShownAtom))
      set(playerPanelPinnedAtom, false);
    set(playerPanelExpandedAtom, false);
  },
);

/** A player's screen may open now without a press. */
export const playerOpensByItselfAtom = atom((get) =>
  opensByItself({
    fits: get(playerPanelFitsAtom),
    pinned: get(playerPanelPinnedAtom),
  }),
);
