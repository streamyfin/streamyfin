import {
  AUTO_BITRATE_VALUE,
  MAX_BITRATE_KEY,
  ORIGINAL_BITRATE_KEY,
} from "@/constants/Bitrate";
import {
  CHROMECAST_STICK_AUTO_MAX_BITRATE,
  CHROMECAST_STICK_MODEL,
  REMOTE_QUALITY_KNOWN_TARGETS_MAX,
} from "@/constants/Cast";
import type {
  RemoteTarget,
  RemoteTargetKind,
} from "@/modules/mpv-player/src/cast/Cast.types";
import {
  type BitrateRequest,
  REMOTE_BITRATES,
  toBitrateRequest,
} from "@/utils/bitrate";

/** A receiver the app connected to, listed by the remote quality settings. */
export interface KnownTarget {
  id: string;
  name: string;
  kind: RemoteTargetKind;
}

/**
 * The quality a receiver plays at, as keys of `REMOTE_BITRATES`: per kind of target, then per
 * known target. The item page's quality is this device's own and caps no cast.
 */
export interface RemotePlaybackQuality {
  byKind: Partial<Record<RemoteTargetKind, string>>;
  byTarget: Record<string, string>;
  known: KnownTarget[];
}

export const NO_REMOTE_QUALITY: RemotePlaybackQuality = Object.freeze({
  byKind: {},
  byTarget: {},
  known: [],
});

/** A receiver cannot be forced to play the original file: stored for one, that quality is Max. */
export const remoteQualityKey = <T extends string | undefined>(key: T) =>
  key === ORIGINAL_BITRATE_KEY ? MAX_BITRATE_KEY : key;

/**
 * The target's own quality, else its kind's, else Auto, the cast's default: what the link to the
 * server measures. Max is the receiver's own ceiling, and a key no longer offered is the default.
 */
export const bitrateRequestFor = (
  target: Pick<RemoteTarget, "id" | "kind">,
  quality: RemotePlaybackQuality | undefined,
): BitrateRequest => {
  const key = remoteQualityKey(
    quality?.byTarget[target.id] ?? quality?.byKind[target.kind],
  );
  const bitrate = REMOTE_BITRATES.find((choice) => choice.key === key);
  return bitrate ? toBitrateRequest(bitrate) : AUTO_BITRATE_VALUE;
};

/**
 * The bitrate Auto hands a receiver of this model: what the link measured,
 * held under the Chromecast stick's ceiling there, which also stands in for a
 * measure that failed.
 */
export const autoBitrateOn = (
  measured: number | undefined,
  model: string | null | undefined,
): number | undefined =>
  model === CHROMECAST_STICK_MODEL
    ? Math.min(
        measured ?? CHROMECAST_STICK_AUTO_MAX_BITRATE,
        CHROMECAST_STICK_AUTO_MAX_BITRATE,
      )
    : measured;

/** A connection puts the target first, under its name of now; past the cap the oldest goes, its quality with it. */
export const rememberTarget = (
  quality: RemotePlaybackQuality,
  target: RemoteTarget,
): RemotePlaybackQuality => {
  const known = [
    { id: target.id, name: target.name, kind: target.kind },
    ...quality.known.filter((entry) => entry.id !== target.id),
  ].slice(0, REMOTE_QUALITY_KNOWN_TARGETS_MAX);
  const kept = new Set(known.map((entry) => entry.id));
  const byTarget = Object.fromEntries(
    Object.entries(quality.byTarget).filter(([id]) => kept.has(id)),
  );
  return { ...quality, known, byTarget };
};

/** No key goes back to the kind's quality. */
export const setTargetQuality = (
  quality: RemotePlaybackQuality,
  id: string,
  key: string | undefined,
): RemotePlaybackQuality => {
  const { [id]: _previous, ...others } = quality.byTarget;
  return {
    ...quality,
    byTarget: key === undefined ? others : { ...others, [id]: key },
  };
};

export const setKindQuality = (
  quality: RemotePlaybackQuality,
  kind: RemoteTargetKind,
  key: string,
): RemotePlaybackQuality => ({
  ...quality,
  byKind: { ...quality.byKind, [kind]: key },
});

export const forgetTarget = (
  quality: RemotePlaybackQuality,
  id: string,
): RemotePlaybackQuality => ({
  ...setTargetQuality(quality, id, undefined),
  known: quality.known.filter((entry) => entry.id !== id),
});
