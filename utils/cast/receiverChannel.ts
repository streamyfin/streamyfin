import type {
  CastReceiverChannel,
  ReceiverChannelState,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";

/**
 * The channel the app is on: the user's choice, else the build's default. Null where Cast does not exist,
 * a TV for one, so a screen has nothing to show.
 */
export const effectiveReceiverChannel = (
  chosen: CastReceiverChannel | null | undefined,
  state: ReceiverChannelState | null,
): CastReceiverChannel | null =>
  state === null ? null : (chosen ?? state.defaultChannel);

/**
 * Hands the choice to the native copy, which the next launch reads before any JS runs; null clears it so the
 * build's default applies again. Resolves to null where Cast does not exist.
 */
export const syncReceiverChannel = async (
  chosen: CastReceiverChannel | null | undefined,
): Promise<ReceiverChannelState | null> => {
  const native = CastNative;
  if (!native?.isAvailable()) return null;
  return native.setReceiverChannel(chosen ?? null);
};
