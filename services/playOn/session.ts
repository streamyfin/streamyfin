import {
  type BaseItemDto,
  GeneralCommandType,
  type SessionInfoDto,
  type UserDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { RECEIVER_NEXT_ITEM_WAIT_MS } from "@/constants/Cast";
import {
  PLAY_ON_BETWEEN_ITEMS_MS,
  PLAY_ON_END_MARGIN_SECONDS,
  PLAY_ON_HANG_MS,
  PLAY_ON_SEEK_SETTLE_SECONDS,
} from "@/constants/PlayOn";
import {
  PLAY_ON_ID_PREFIX,
  type PlayOnCapabilities,
  type PlayOnDevice,
  type PlayOnPlaybackRecord,
  type ReceiverPlayRequest,
  type RemotePlaybackPhase,
} from "@/modules/mpv-player/src/cast/Cast.types";
import {
  secondsToTicksExact,
  ticksToSecondsExact,
} from "@/utils/audiobooks/books";
import { textCollator } from "@/utils/collation";
import { sessionSupportsCommand } from "@/utils/jellyfin/playbackModes";
import type { PlayRequest } from "@/utils/nativePlayer/playRequest";

/**
 * What a Jellyfin session says, as this app shows it: the devices of the output sheet, what one can be asked and what
 * it plays. Values in, values out: the controller does the asking.
 */

export const playOnIdOf = (jellyfinDeviceId: string): string =>
  `${PLAY_ON_ID_PREFIX}${jellyfinDeviceId}`;

const canAll = (
  session: SessionInfoDto | null,
  ...commands: GeneralCommandType[]
): boolean =>
  !!session &&
  commands.every((command) => sessionSupportsCommand(session, command));

/**
 * The devices of the sessions the server lets this user control, without this one. By name, then id: the server puts
 * the last active one first, and a row must not move under a finger. A device signed in twice is one row.
 */
export const playOnDevices = (
  sessions: SessionInfoDto[],
  ownDeviceId: string,
  language: string | undefined,
): PlayOnDevice[] => {
  const ids = new Set(
    sessions.flatMap(({ DeviceId }) =>
      DeviceId && DeviceId !== ownDeviceId ? [playOnIdOf(DeviceId)] : [],
    ),
  );
  const devices = [...ids].map((id): PlayOnDevice => {
    const session = sessionOfDevice(sessions, id);
    return {
      id,
      name: session?.DeviceName ?? "",
      client: session?.Client || null,
      volume: canAll(session, GeneralCommandType.SetVolume),
    };
  });
  const collator = textCollator(language);
  return devices.sort(
    (a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1),
  );
};

/** The session of a Play On device; the one that plays when two share its id. */
export const sessionOfDevice = (
  sessions: SessionInfoDto[],
  playOnId: string,
): SessionInfoDto | null => {
  const own = sessions.filter(
    ({ DeviceId }) => !!DeviceId && playOnIdOf(DeviceId) === playOnId,
  );
  return own.find(({ NowPlayingItem }) => !!NowPlayingItem) ?? own[0] ?? null;
};

/**
 * Whether this user may control a session of the server's whole list, by the rule the server filters its list of
 * controllable ones with. It decides what a screen offers; the server decides again at the press.
 */
export const mayControlSession = (
  session: SessionInfoDto,
  user: UserDto | null | undefined,
  ownDeviceId: string | undefined,
): boolean =>
  !!session.SupportsRemoteControl &&
  !!session.DeviceId &&
  session.DeviceId !== ownDeviceId &&
  (session.UserId === user?.Id ||
    !!session.AdditionalUsers?.some(({ UserId }) => UserId === user?.Id) ||
    !!user?.Policy?.EnableRemoteControlOfOtherUsers);

export const playOnCapabilities = (
  session: SessionInfoDto | null,
): PlayOnCapabilities => {
  const can = (...commands: GeneralCommandType[]) =>
    canAll(session, ...commands);
  return {
    seek: !!session?.PlayState?.CanSeek,
    // No command names it: every client that plays takes NextTrack and PreviousTrack as it takes a pause.
    skip: !!session,
    audioTracks: can(GeneralCommandType.SetAudioStreamIndex),
    subtitleTracks: can(GeneralCommandType.SetSubtitleStreamIndex),
    volume: can(GeneralCommandType.SetVolume),
    mute: can(GeneralCommandType.Mute, GeneralCommandType.Unmute),
    navigate: can(
      GeneralCommandType.MoveUp,
      GeneralCommandType.MoveDown,
      GeneralCommandType.MoveLeft,
      GeneralCommandType.MoveRight,
      GeneralCommandType.Select,
      GeneralCommandType.Back,
    ),
    text: can(GeneralCommandType.SendString),
    message: can(GeneralCommandType.DisplayMessage),
    repeat: can(GeneralCommandType.SetRepeatMode),
  };
};

/** An item as the device last showed it. */
export interface PlayedItem {
  item: BaseItemDto;
  positionSec: number;
  durationSec: number;
  /** Null when the device does not say. */
  audioIndex: number | null;
  /** -1 for none; null when the device does not say. */
  subtitleIndex: number | null;
  mediaSourceId: string | null;
  playMethod: string | null;
  paused: boolean;
  isLive: boolean;
  isAudio: boolean;
  /** The device repeats it or its queue. Kept here, as the server forgets it with the item. */
  repeats: boolean;
}

/** What is known of the device controlled, from one answer of the server to the next. */
export interface FollowedDevice {
  /** The last answer that had the device; null before the first. */
  session: SessionInfoDto | null;
  /** Since when the server's answers miss it. */
  missingSince: number | null;
  /** The item it plays, or the last one, which it gave up at `leftAt`. */
  played: PlayedItem | null;
  leftAt: number | null;
  /** When its check-in last moved, or it last did not have to: it plays nothing, or is paused. */
  aliveAt: number;
}

export const NOT_FOLLOWED: FollowedDevice = Object.freeze({
  session: null,
  missingSince: null,
  played: null,
  leftAt: null,
  aliveAt: 0,
});

const playedItemOf = (session: SessionInfoDto): PlayedItem | null => {
  const { NowPlayingItem: item, PlayState: state } = session;
  if (!item?.Id) return null;
  return {
    item,
    positionSec: ticksToSecondsExact(state?.PositionTicks),
    durationSec: ticksToSecondsExact(item.RunTimeTicks),
    audioIndex: state?.AudioStreamIndex ?? null,
    subtitleIndex: state?.SubtitleStreamIndex ?? null,
    mediaSourceId: state?.MediaSourceId ?? null,
    playMethod: state?.PlayMethod ?? null,
    paused: !!state?.IsPaused,
    isLive: !!state?.LiveStreamId || item.Type === "TvChannel",
    isAudio: item.MediaType === "Audio",
    repeats: (state?.RepeatMode ?? "RepeatNone") !== "RepeatNone",
  };
};

/** Takes an answer of the server in: `session` is null when the device is not in it. */
export const followDevice = (
  before: FollowedDevice,
  session: SessionInfoDto | null,
  now: number,
): FollowedDevice => {
  if (!session) return { ...before, missingSince: before.missingSince ?? now };
  const played = playedItemOf(session);
  const checkInStands =
    !!played &&
    !played.paused &&
    before.played?.paused === false &&
    before.leftAt === null &&
    before.played.item.Id === played.item.Id &&
    before.session?.LastPlaybackCheckIn === session.LastPlaybackCheckIn;
  return {
    session,
    missingSince: null,
    played: played ?? before.played,
    leftAt: played || !before.played ? null : (before.leftAt ?? now),
    aliveAt: checkInStands ? before.aliveAt : now,
  };
};

const playedToItsEnd = ({ positionSec, durationSec }: PlayedItem): boolean =>
  durationSec > 0 && positionSec >= durationSec - PLAY_ON_END_MARGIN_SECONDS;

/**
 * `stopAsked`: a stop from here, after which the device has no next item to wait for. `isLast`: the item was the last of
 * the list this phone sent; what follows one started elsewhere is not known.
 */
export const phaseOfDevice = (
  { played, leftAt }: FollowedDevice,
  now: number,
  { stopAsked, isLast }: { stopAsked: boolean; isLast: boolean },
): RemotePlaybackPhase => {
  if (!played) return "none";
  if (leftAt === null) return played.paused ? "paused" : "playing";
  if (stopAsked) return "stopped";
  const atEnd = playedToItsEnd(played);
  const wait =
    atEnd && (!isLast || played.repeats)
      ? RECEIVER_NEXT_ITEM_WAIT_MS
      : PLAY_ON_BETWEEN_ITEMS_MS;
  if (now - leftAt < wait) return "between";
  return atEnd ? "ended" : "stopped";
};

/** The device is near where a play or a seek asked it to be, `sinceMs` after it was sent. */
export const isNearAsked = (
  played: PlayedItem,
  askedSec: number,
  sinceMs = 0,
): boolean =>
  played.positionSec >= askedSec - PLAY_ON_SEEK_SETTLE_SECONDS &&
  played.positionSec <= askedSec + sinceMs / 1000 + PLAY_ON_SEEK_SETTLE_SECONDS;

/**
 * A device asked to play the item it was playing already shows it all along: whether it plays with the tracks asked,
 * those it names.
 */
export const hasTracksAsked = (
  { audioIndex, subtitleIndex }: PlayedItem,
  request: ReceiverPlayRequest,
): boolean =>
  (request.audioStreamIndex === undefined ||
    audioIndex === null ||
    audioIndex === request.audioStreamIndex) &&
  (request.subtitleStreamIndex === undefined ||
    subtitleIndex === null ||
    subtitleIndex === request.subtitleStreamIndex);

/** It says it plays and no longer checks in: the server moves its position on all the same. */
export const deviceHangs = (
  { played, leftAt, aliveAt }: FollowedDevice,
  now: number,
): boolean =>
  !!played &&
  leftAt === null &&
  !played.paused &&
  now - aliveAt >= PLAY_ON_HANG_MS;

/** The part of the record that is what the device says; the controller adds what this phone asked and sent. */
export const recordOfDevice = (
  followed: FollowedDevice,
): Pick<
  PlayOnPlaybackRecord,
  | "itemId"
  | "title"
  | "playMethod"
  | "positionSec"
  | "durationSec"
  | "audioIndex"
  | "subtitleIndex"
  | "volume"
  | "muted"
  | "goesOnHere"
  | "capabilities"
> => {
  const { played, session } = followed;
  const level = session?.PlayState?.VolumeLevel;
  return {
    itemId: played?.item.Id ?? null,
    title: played?.item.Name ?? null,
    playMethod: played?.playMethod ?? null,
    positionSec: played?.positionSec ?? 0,
    durationSec: played?.durationSec ?? 0,
    audioIndex: played?.audioIndex ?? -1,
    subtitleIndex: played?.subtitleIndex ?? -1,
    volume: level == null ? null : Math.min(Math.max(level / 100, 0), 1),
    muted: !!session?.PlayState?.IsMuted,
    goesOnHere: !!played && !played.isLive && !played.isAudio,
    capabilities: playOnCapabilities(session),
  };
};

/**
 * What the device plays, as a request to play it here from where it is. Nothing for live TV, whose position means
 * nothing here.
 */
export const playRequestOfDevice = (
  played: PlayedItem,
): Omit<PlayRequest, "offline"> | null =>
  played.isLive || !played.item.Id
    ? null
    : {
        itemId: played.item.Id,
        mediaSourceId: played.mediaSourceId ?? undefined,
        audioIndex: played.audioIndex ?? undefined,
        subtitleIndex: played.subtitleIndex ?? undefined,
        playbackPositionTicks: secondsToTicksExact(played.positionSec),
      };
