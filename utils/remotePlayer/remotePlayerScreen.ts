import type { createStore } from "jotai";
import { dismissNativePlayer } from "@/modules/mpv-player/src/NativePlayerPresentation";
import {
  presentRemotePlayer,
  updateRemotePlayer,
  updateRemotePlayerPlace,
} from "@/modules/mpv-player/src/RemotePlayerPresentation";
import type { RemotePlayerPresentConfig } from "@/modules/mpv-player/src/RemotePlayerPresentation.types";
import {
  playerPanelExpandedAtom,
  playerPanelFitsAtom,
  remotePanelUpAtom,
} from "@/utils/atoms/playerPanel";
import {
  type PlayerScreenPlace,
  playerScreenPlace,
  screenStand,
} from "@/utils/player/playerPanel";

/**
 * The remote player's screen and where it stands. The only caller of `presentRemotePlayer` and `updateRemotePlayer`:
 * a config sent without its place would put the panel full screen.
 */

type Store = Pick<ReturnType<typeof createStore>, "get" | "set">;

const standsAt = (
  store: Store,
  place: PlayerScreenPlace,
  expanded: boolean,
) => {
  store.set(playerPanelExpandedAtom, expanded);
  store.set(remotePanelUpAtom, place === "panel");
};

/** Opens it, in the panel where one fits. A native refusal is the caller's. */
export const openRemoteScreen = async (
  store: Store,
  config: RemotePlayerPresentConfig,
): Promise<void> => {
  const place = playerScreenPlace({
    fits: store.get(playerPanelFitsAtom),
    expanded: false,
  });
  standsAt(store, place, false);
  try {
    await presentRemotePlayer({ ...config, ...screenStand(place, false) });
  } catch (error) {
    store.set(remotePanelUpAtom, false);
    throw error;
  }
};

/** The whole config of the screen up, where it stands now; false when none is up. */
export const updateRemoteScreen = (
  store: Store,
  config: RemotePlayerPresentConfig,
): Promise<boolean> => {
  const stand = store.get(remotePanelUpAtom)
    ? screenStand("panel", false)
    : screenStand("fullScreen", store.get(playerPanelExpandedAtom));
  return updateRemotePlayer({ ...config, ...stand });
};

/** The screen asks for the other place. The panel asked back where the window no longer fits it: it closes. */
export const moveRemoteScreen = async (
  store: Store,
  place: PlayerScreenPlace,
): Promise<void> => {
  // Only the panel's full screen goes back to it: one that closed meanwhile has nothing left to move.
  if (place === "panel" && !store.get(playerPanelExpandedAtom)) return;
  if (place === "panel" && !store.get(playerPanelFitsAtom)) {
    await dismissNativePlayer();
    return;
  }
  const expanded = place === "fullScreen";
  standsAt(store, place, expanded);
  await updateRemotePlayerPlace(place, expanded);
};
