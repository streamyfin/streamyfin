import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { Platform } from "react-native";
import {
  AUDIO_ENGINE_BUSY,
  REMOTE_PLAY_ITEM_TIMEOUT_MS,
  REMOTE_PLAY_QUEUE_TIMEOUT_MS,
} from "@/constants/Audio";
import { MUSIC_PLAY_QUEUE_MAX_ITEMS } from "@/constants/Music";
import {
  NATIVE_PLAYER_CLOSE_POLL_MS,
  NATIVE_PLAYER_CLOSE_WAIT_MS,
} from "@/constants/Playback";
import {
  dismissNativePlayer,
  isNativePlayerPresented,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { waitForLocalStarts } from "@/utils/audio/localStarts";
import { ticksToSecondsExact } from "@/utils/audiobooks/books";
import { queueWindow } from "@/utils/cast/jellyfinReceiver";
import {
  choosePlay,
  chooseRemotePlay,
  currentPlayChoice,
  isLatestPlayChoice,
} from "@/utils/cast/playTarget";
import { canPlayRemotely } from "@/utils/directPlayer/remoteCommands";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { parseRemotePlayCommand } from "@/utils/nativePlayer/parseRemotePlayCommand";
import type { PlayRequest } from "@/utils/nativePlayer/playRequest";
import { waitForClosingNativePlayer } from "@/utils/player/waitForClosingPlayer";
import { store } from "@/utils/store";
import { syncPlayLookupChunks } from "@/utils/syncplay/queueItems";
import { isVideoSessionOpen } from "@/utils/videoSession";
import type { AudioSession } from "./AudioSession";
import type { MusicContent } from "./musicContent";

/** What the video player is left to play. */
export interface RemoteVideo {
  req: PlayRequest;
  /** Its item, when it was read. */
  item?: BaseItemDto;
  /** To call once a player took it or declined it: songs added since wait for that. */
  opened: () => void;
}

type Subscribe = (type: string, handler: (data: unknown) => void) => () => void;

interface Receiver {
  subscribe: Subscribe;
  /** Songs are about to play: a video still on its way gives way to them. */
  onSongs?: () => void;
  /** Read again until the songs start: a group joined meanwhile keeps its player. */
  isInGroup?: () => boolean;
}

const isSong = (item: BaseItemDto | undefined) => item?.Type === "Audio";

/** Aborted by hand: a request's own timeout only counts idle time on iOS. */
const readWithin = async <T>(
  ms: number,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await read(controller.signal);
  } catch (error) {
    writeErrorLog("Reading the items of a remote play failed", error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

/** The items behind the ids, by id. A batch the server fails is left out: the rest still plays. */
const readItems = async (api: Api, userId: string, ids: string[]) => {
  const answers = await Promise.all(
    syncPlayLookupChunks(ids).map((batch) =>
      readWithin(REMOTE_PLAY_QUEUE_TIMEOUT_MS, (signal) =>
        getLibraryApi(api).getItems({ userId, ids: batch }, { signal }),
      ),
    ),
  );
  return new Map(
    answers
      .flatMap((answer) => answer?.data.Items ?? [])
      .map((item) => [item.Id, item]),
  );
};

/** Notes a Stop sent while a command is still being read: no player is there yet to take it. */
const watchStop = (subscribe: Subscribe) => {
  let stopped = false;
  const note = (data: unknown) => {
    const { Command, Name } = (data ?? {}) as Record<string, unknown>;
    if ((Command ?? Name) === "Stop") stopped = true;
  };
  const leave = [
    subscribe("Playstate", note),
    subscribe("GeneralCommand", note),
  ];
  return {
    isStopped: () => stopped,
    end: () => {
      for (const unsubscribe of leave) unsubscribe();
    },
  };
};

/**
 * Takes a "Play" command from another client. Songs go to the audio session, as a queue or added to the one there;
 * anything else is handed back for the video player. The command holds ids only, so the item it starts with is read
 * first, and its type decides.
 *
 * PlayShuffle and PlayInstantMix never arrive: the server makes the list itself and sends it as PlayNow.
 */
export const createRemotePlay = ({
  session,
  content,
}: {
  session: AudioSession;
  content: MusicContent;
}) => {
  let latestPlayNow = 0;
  /** The last choice an add made: a later one is a play pressed here. */
  let addChoice = 0;
  /** The same for the last claim an add made. */
  let isLatestAddClaim = () => false;
  // Songs added right after a list go behind it, not in place of it.
  let lastCommand: Promise<unknown> = Promise.resolve();

  /**
   * Android gives a film's mpv back a moment after its player closed, and refuses the songs until then: they are asked
   * again for that long, unless dropped or paused.
   */
  const startOnceFree = async (
    start: () => Promise<void>,
    isDropped: () => boolean,
  ) => {
    let refused = false;
    let isPaused = false;
    const leaveEvents = session.subscribeEvents((event) => {
      if (event.type === "error" && event.message === AUDIO_ENGINE_BUSY)
        refused = true;
    });
    const leaveState = session.subscribe(() => {
      const { state, playWhenReady } = session.getSnapshot();
      // A refusal drops the play asked too, but always as an error.
      if (state !== "error") isPaused = !playWhenReady;
    });
    try {
      await start();
      const deadline = Date.now() + NATIVE_PLAYER_CLOSE_WAIT_MS;
      while (
        session.getSnapshot().state !== "playing" &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) =>
          setTimeout(resolve, NATIVE_PLAYER_CLOSE_POLL_MS),
        );
        if (isDropped()) return;
        if (!refused) continue;
        refused = false;
        if (!isPaused) await content.play();
      }
    } finally {
      leaveEvents();
      leaveState();
    }
  };

  const take = async (
    command: Record<string, unknown>,
    req: PlayRequest,
    { subscribe, onSongs, isInGroup }: Receiver,
    commandBefore: Promise<unknown>,
  ): Promise<Omit<RemoteVideo, "opened"> | null> => {
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    const owner = accountKeyFor(store.get(userAtom));
    const isNext = command.PlayCommand === "PlayNext";
    const isAdd = isNext || command.PlayCommand === "PlayLast";
    // An add is a play choice only once something else plays for it.
    const choice = isAdd ? currentPlayChoice() : choosePlay();
    // A song or a book tapped here claims the session, not the choice.
    let isLatestClaim = isAdd ? () => true : session.claimPlay();
    const isUnclaimed = session.watchClaims();
    const entriesBefore = session.getSnapshot().entries;
    if (!isAdd) latestPlayNow += 1;
    const playNow = latestPlayNow;
    if (!api || !userId) {
      if (isAdd) choosePlay();
      return { req };
    }
    const stop = watchStop(subscribe);
    const isOvertaken = () =>
      !isLatestPlayChoice(choice) && !(isAdd && isLatestPlayChoice(addChoice));
    const isDropped = () =>
      stop.isStopped() ||
      playNow !== latestPlayNow ||
      (!isAdd && isOvertaken()) ||
      !isLatestClaim() ||
      owner !== accountKeyFor(store.get(userAtom)) ||
      !canPlayRemotely();
    const areSongsDropped = () => isDropped() || isInGroup?.() === true;
    try {
      // The read the native player starts with, which then plays from this one.
      const answer = await readWithin(REMOTE_PLAY_ITEM_TIMEOUT_MS, (signal) =>
        getLibraryApi(api).getItem({ itemId: req.itemId, userId }, { signal }),
      );
      const item = answer?.data;
      if (isAdd) await commandBefore;
      if (isDropped()) return null;
      // The JS player page has no way to be closed from here: it takes the song, as it takes a film.
      const isOnPage = isVideoSessionOpen() && !isNativePlayerPresented();
      if (!isSong(item) || (!isAdd && isOnPage)) {
        if (isAdd && isOvertaken()) return null;
        if (isAdd) addChoice = choosePlay();
        return { req, item };
      }

      const at = Number(command.StartIndex);
      const sent = command.ItemIds as string[];
      // Capped as the app's own queues, around the song asked.
      const { items: ids, startIndex } = queueWindow(
        sent,
        sent[at] === req.itemId ? at : 0,
        MUSIC_PLAY_QUEUE_MAX_ITEMS,
      );
      const items = await readItems(api, userId, ids);
      items.set(req.itemId, item as BaseItemDto);
      const songsOf = (list: string[]) =>
        list
          .map((id) => items.get(id))
          .filter((song): song is BaseItemDto => isSong(song));
      const songs = songsOf(ids);
      const index = songsOf(ids.slice(0, startIndex)).length;
      const startSeconds = ticksToSecondsExact(req.playbackPositionTicks);
      if (areSongsDropped()) return null;

      if (isAdd) {
        // A play pressed here before them keeps its turn: they go behind what it starts. The time counts from its
        // press, so songs added one after the other share it.
        const isReadHere = !(await waitForLocalStarts(
          REMOTE_PLAY_QUEUE_TIMEOUT_MS,
        ));
        if (areSongsDropped()) return null;
        const isStartingHere = content.isStarting();
        const { kind, live, state, entries } = session.getSnapshot();
        const isIdle = !live || state === "ended" || state === "error";
        const isClaimed = !isUnclaimed() && !isLatestAddClaim();
        const waits =
          isReadHere ||
          isStartingHere ||
          isVideoSessionOpen() ||
          isOvertaken() ||
          isClaimed;
        // Added to a book, songs replace it and start: not over what plays instead, nor over a book started since.
        if (
          kind === "book" &&
          !isStartingHere &&
          (waits || entries !== entriesBefore)
        )
          return null;
        if (waits || (kind === "music" && entries.length > 0)) {
          if (isNext) content.playNext(songs);
          else content.addToQueue(songs);
          if (waits || !isIdle) return null;
          const first = session
            .getSnapshot()
            .entries.findIndex((entry) => !entries.includes(entry));
          // Nothing plays: the songs start, in the queue left there.
          addChoice = choosePlay();
          await session.jumpToIndex(first + index, {
            startSeconds,
            play: true,
          });
          return null;
        }
        addChoice = choosePlay();
        isLatestClaim = session.claimPlay();
        isLatestAddClaim = isLatestClaim;
      } else onSongs?.();

      const start = () =>
        content.start(songs, {
          index,
          startSeconds,
          // The other client shows the queue in the order it sent.
          shuffled: false,
          isDropped: areSongsDropped,
        });
      if (isAdd || !isVideoSessionOpen()) {
        await start();
        return null;
      }
      await dismissNativePlayer();
      await waitForClosingNativePlayer();
      if (areSongsDropped()) return null;
      await startOnceFree(start, areSongsDropped);
      return null;
    } catch (error) {
      logAndCaptureError("Playing a remote queue failed", error);
      return null;
    } finally {
      stop.end();
    }
  };

  return async (
    command: unknown,
    receiver: Receiver,
  ): Promise<RemoteVideo | null> => {
    const req = parseRemotePlayCommand(command);
    if (!req) return null;
    let opened = () => {};
    const opening = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const taken = take(
      command as Record<string, unknown>,
      req,
      receiver,
      lastCommand,
    );
    lastCommand = taken.then((video) => (video ? opening : undefined));
    const video = await taken;
    return video && { ...video, opened };
  };
};

let receive: ReturnType<typeof createRemotePlay> | undefined;

/**
 * The app's reader of "Play" commands: null once there is nothing left for the video player to do. A SyncPlay group
 * takes the item itself, and the TV has no music player, so neither reads it first.
 */
export const receiveRemotePlay = async (
  command: unknown,
  receiver: Receiver,
): Promise<RemoteVideo | null> => {
  if (Platform.isTV || receiver.isInGroup?.()) {
    const req = chooseRemotePlay(command);
    return req && { req, opened: () => {} };
  }
  if (!receive) {
    // Required here, so the TV never loads the audio session.
    const { audioSession } =
      require("./AudioSession") as typeof import("./AudioSession");
    const { musicContent } =
      require("./musicContent") as typeof import("./musicContent");
    receive = createRemotePlay({
      session: audioSession,
      content: musicContent,
    });
  }
  return receive(command, receiver);
};
