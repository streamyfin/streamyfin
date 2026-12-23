import type { createStore } from "jotai";
import { dismissAudioPlayer } from "@/modules/mpv-player/src/AudioPlayerPresentation";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { writeErrorLog } from "@/utils/log";

type Store = Pick<ReturnType<typeof createStore>, "get" | "set">;

/**
 * Native shows one player's screen at a time: the audio screen goes before
 * another one comes. No longer wanted, it does not come back over it. What it
 * played is left as it is.
 */
export const closeAudioScreen = async (store: Store): Promise<void> => {
  if (!store.get(audioPlayerOpenAtom)) return;
  store.set(audioPlayerOpenAtom, false);
  // Still up after a failure, native refuses the next player, which its caller then says.
  await dismissAudioPlayer().catch((error) =>
    writeErrorLog("The audio screen did not make way", error),
  );
};
