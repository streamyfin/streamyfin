import {
  NATIVE_PLAYER_CLOSE_POLL_MS,
  NATIVE_PLAYER_CLOSE_WAIT_MS,
} from "@/constants/Playback";
import { isNativePlayerPresented } from "@/modules/mpv-player/src/NativePlayerPresentation";

/**
 * Waits, briefly, for a native player that is closing to be gone. On iOS the
 * module keeps its session until the closing animation has ended, a few
 * hundred ms after onDismiss said it to JS, and refuses a new player until
 * then (Sentry REACT-NATIVE-BR). Android drops it within the pass that emits
 * onDismiss. Past the wait the present goes ahead, and a refusal then is
 * reported as before.
 */
export const waitForClosingNativePlayer = async () => {
  const deadline = Date.now() + NATIVE_PLAYER_CLOSE_WAIT_MS;
  while (isNativePlayerPresented() && Date.now() < deadline) {
    await new Promise((resolve) =>
      setTimeout(resolve, NATIVE_PLAYER_CLOSE_POLL_MS),
    );
  }
};
