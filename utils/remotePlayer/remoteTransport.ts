import {
  type CastClient,
  castClientFor,
  currentRemoteSession,
  remotePlayback,
} from "@/modules/mpv-player/src/cast";
import { playOn } from "@/services/playOn";

export interface RemoteTransport
  extends Pick<CastClient, "play" | "pause" | "seek"> {
  /** Where it is now, a seek just asked included. */
  positionSec(): number;
}

/** The transport of the TV connected now, for a press outside the native remote; null with none. */
export const remoteTransport = (): RemoteTransport | null => {
  const session = currentRemoteSession();
  if (!session) return null;
  if (session.castSessionId !== null)
    return {
      ...castClientFor(session),
      positionSec: () => remotePlayback().positionSec,
    };
  return {
    play: () => playOn.press({ type: "play" }),
    pause: () => playOn.press({ type: "pause" }),
    seek: (positionSec) => playOn.press({ type: "seek", positionSec }),
    positionSec: () => playOn.state()?.record.positionSec ?? 0,
  };
};
