import {
  dismissAudioPlayer,
  presentAudioPlayer,
  updateAudioPlayer,
} from "@/modules/mpv-player/src/AudioPlayerPresentation";
import type { AudioPlayerPresentConfig } from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { waitForClosingNativePlayer } from "@/utils/player/waitForClosingPlayer";

/**
 * The native audio screen, brought to what is wanted of it: up on a config,
 * kept on the latest one, down on null. One move at a time, since native
 * refuses a screen until the last one is gone, which it says after `onDismiss`
 * (learned fact native-player-presented-after-dismiss). `onGone` is called when
 * the screen is not there though it was wanted: closed by hand, or refused.
 */
export const createAudioPlayerScreen = (onGone: () => void) => {
  let wanted: AudioPlayerPresentConfig | null = null;
  /** What the screen was last sent; null with none up. */
  let sent: AudioPlayerPresentConfig | null = null;
  let moving = false;
  let closing = false;

  const lost = () => {
    wanted = null;
    sent = null;
    onGone();
  };

  const present = async (config: AudioPlayerPresentConfig) => {
    sent = config;
    try {
      // The one closed by hand is still there while its animation lasts.
      await waitForClosingNativePlayer();
      sent = wanted;
      if (!wanted) return;
      await presentAudioPlayer(wanted);
    } catch (error) {
      writeErrorLog("The audio player did not open", error);
      lost();
    }
  };

  const dismiss = async () => {
    closing = true;
    try {
      await dismissAudioPlayer();
    } catch (error) {
      logAndCaptureError("The audio player did not close", error);
    }
    closing = false;
    sent = null;
  };

  const update = async (config: AudioPlayerPresentConfig) => {
    sent = config;
    const up = await updateAudioPlayer(config);
    if (!up && sent && !closing) lost();
  };

  const follow = async () => {
    if (moving) return;
    moving = true;
    while (Boolean(wanted) !== Boolean(sent)) {
      if (wanted) await present(wanted);
      else await dismiss();
    }
    moving = false;
    if (wanted && wanted !== sent) await update(wanted);
  };

  return {
    /** Shows a config, or nothing with null. */
    show(config: AudioPlayerPresentConfig | null) {
      wanted = config;
      follow().catch((error) =>
        logAndCaptureError("The audio player did not take an update", error),
      );
    },
    /** Native closed it. A dismissal asked for here is no news, and may be followed by another opening. */
    dismissed() {
      if (!closing) lost();
    },
  };
};
