import { PLAY_ON_OPEN_WAIT_MS } from "@/constants/PlayOn";
import {
  disconnectRemoteTarget,
  onRemotePlaybackChanged,
  onRemoteTargetChanged,
  remotePlayback,
  remoteTarget,
} from "@/modules/mpv-player/src/cast";
import { playOn } from "@/services/playOn";
import { playOnIdOf } from "@/services/playOn/session";
import {
  type OpenedPlayerScreen,
  openPlayerScreen,
} from "@/utils/player/openPlayerScreen";
import type { RemotePlayDeps } from "./playOnRemote";

/** What `read` gives once it gives something, heard from the target and its playback; null after the wait. */
const once = <T>(read: () => T | null): Promise<T | null> =>
  new Promise((resolve) => {
    const settle = (value: T | null) => {
      clearTimeout(timer);
      for (const subscription of subscriptions) subscription.remove();
      resolve(value);
    };
    const check = () => {
      const value = read();
      if (value !== null) settle(value);
    };
    const timer = setTimeout(() => settle(null), PLAY_ON_OPEN_WAIT_MS);
    const subscriptions = [
      onRemoteTargetChanged(check),
      onRemotePlaybackChanged(check),
    ];
    check();
  });

/**
 * Makes another Jellyfin client the target and opens the remote on what it plays. The TV held until then is let go of
 * first: chosen over it, as the output sheet's Change does, the device would get that TV's video in place of its own.
 * "unavailable" when that TV does not let go, the server does not let this user control the device, or it said nothing
 * in time.
 */
export const openRemoteOnDevice = async (
  deps: RemotePlayDeps,
  jellyfinDeviceId: string,
): Promise<OpenedPlayerScreen | "unavailable"> => {
  const deviceId = playOnIdOf(jellyfinDeviceId);
  const { target } = remoteTarget();
  if (target && target.id !== deviceId) {
    await disconnectRemoteTarget({ stopPlayback: false });
    // Still held, it would be left for the device after all, and a receiver stops then.
    if (!(await once(() => (remoteTarget().state === "none" ? true : null))))
      return "unavailable";
  }
  if (!(await playOn.connect(jellyfinDeviceId))) return "unavailable";
  const tv = await once(() => {
    const { state, target } = remoteTarget();
    const { connected, phase } = remotePlayback();
    return state === "connected" &&
      target?.id === deviceId &&
      connected &&
      phase !== "none"
      ? target
      : null;
  });
  return tv ? openPlayerScreen(deps, { tv }) : "unavailable";
};
