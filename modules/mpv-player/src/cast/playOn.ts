import type {
  CastSubscription,
  PlayOnActionPayload,
  PlayOnDevice,
  PlayOnPlaybackRecord,
  RemoteLoadResult,
} from "./Cast.types";
import { CastNative } from "./CastModule";
import { subscribeToCast } from "./cast";

/**
 * The native half of Play On, which shows another Jellyfin client next to the Cast receivers and hands each press back.
 * JS does the talking to the server (services/playOn). The module itself, never through isAvailable(): none of this
 * needs Cast.
 */

export const setPlayOnDevices = async (
  devices: PlayOnDevice[],
): Promise<void> => {
  await CastNative?.setPlayOnDevices(devices);
};

export const publishPlayOnPlayback = async (
  record: PlayOnPlaybackRecord,
): Promise<void> => {
  await CastNative?.publishPlayOnPlayback(record);
};

export const answerPlayOnLoad = async (
  requestId: string,
  result: RemoteLoadResult,
): Promise<void> => {
  await CastNative?.answerPlayOnLoad(requestId, result);
};

/** The device is gone: native ends its session, with `error`, or as if the user had ended it. */
export const endPlayOnSession = async (
  deviceId: string,
  error: string | null,
): Promise<void> => {
  await CastNative?.endPlayOnSession(deviceId, error);
};

export const onPlayOnAction = (
  listener: (payload: PlayOnActionPayload) => void,
): CastSubscription =>
  subscribeToCast("onPlayOnAction", (payload) => listener(payload));
