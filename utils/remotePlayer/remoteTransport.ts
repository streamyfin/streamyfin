import {
  type CastClient,
  castClientFor,
  currentRemoteSession,
} from "@/modules/mpv-player/src/cast";
import { playOn } from "@/services/playOn";

export type RemoteTransport = Pick<CastClient, "play" | "pause" | "seek">;

/** The transport of the TV connected now, for a press outside the native remote; null with none. */
export const remoteTransport = (): RemoteTransport | null => {
  const session = currentRemoteSession();
  if (!session) return null;
  if (session.castSessionId !== null) return castClientFor(session);
  return {
    play: () => playOn.press({ type: "play" }),
    pause: () => playOn.press({ type: "pause" }),
    seek: (positionSec) => playOn.press({ type: "seek", positionSec }),
  };
};
