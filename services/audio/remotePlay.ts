import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { Platform } from "react-native";
import { REMOTE_PLAY_ITEM_TIMEOUT_MS } from "@/constants/Audio";
import {
  dismissNativePlayer,
  isNativePlayerPresented,
} from "@/modules/mpv-player/src/NativePlayerPresentation";
import { accountKeyFor } from "@/utils/accountKey";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { ticksToSecondsExact } from "@/utils/audiobooks/books";
import {
  choosePlay,
  chooseRemotePlay,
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

/** What the video player is left to play, with its item when it was read. */
export interface RemoteVideo {
  req: PlayRequest;
  item?: BaseItemDto;
}

type Subscribe = (type: string, handler: (data: unknown) => void) => () => void;

const isSong = (item: BaseItemDto | undefined) => item?.Type === "Audio";

/** The items behind the ids, by id. A batch the server fails is left out: the rest still plays. */
const readItems = async (api: Api, userId: string, ids: string[]) => {
  const answers = await Promise.all(
    syncPlayLookupChunks(ids).map((batch) =>
      getLibraryApi(api)
        .getItems({ userId, ids: batch })
        .then(({ data }) => data.Items ?? [])
        .catch((error) => {
          writeErrorLog("Reading songs of a remote queue failed", error);
          return [];
        }),
    ),
  );
  return new Map(answers.flat().map((item) => [item.Id, item]));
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
  // Songs added right after a list go behind it, not in place of it.
  let lastCommand: Promise<unknown> = Promise.resolve();

  const take = async (
    command: Record<string, unknown>,
    req: PlayRequest,
    subscribe: Subscribe,
    commandBefore: Promise<unknown>,
  ): Promise<RemoteVideo | null> => {
    const api = store.get(apiAtom);
    const userId = store.get(userAtom)?.Id;
    const owner = accountKeyFor(store.get(userAtom));
    const isNext = command.PlayCommand === "PlayNext";
    const isAdd = isNext || command.PlayCommand === "PlayLast";
    // An add is a play choice only once something else plays for it.
    const choice = isAdd ? null : choosePlay();
    if (!isAdd) latestPlayNow += 1;
    const playNow = latestPlayNow;
    if (!api || !userId) {
      if (isAdd) choosePlay();
      return { req };
    }
    const stop = watchStop(subscribe);
    const isDropped = () =>
      stop.isStopped() ||
      playNow !== latestPlayNow ||
      (choice !== null && !isLatestPlayChoice(choice)) ||
      owner !== accountKeyFor(store.get(userAtom)) ||
      !canPlayRemotely();
    try {
      // The read the native player starts with, which then plays from this one.
      const item = await getLibraryApi(api)
        .getItem(
          { itemId: req.itemId, userId },
          { timeout: REMOTE_PLAY_ITEM_TIMEOUT_MS },
        )
        .then(({ data }) => data)
        .catch(() => undefined);
      if (isDropped()) return null;
      // The JS player page has no way to be closed from here: it takes the song, as it takes a film.
      const isOnPage = isVideoSessionOpen() && !isNativePlayerPresented();
      if (!isSong(item) || (!isAdd && isOnPage)) {
        if (isAdd) choosePlay();
        return { req, item };
      }

      const ids = (command.ItemIds as unknown[]).filter(
        (id): id is string => typeof id === "string",
      );
      const items = await readItems(api, userId, ids);
      items.set(req.itemId, item as BaseItemDto);
      const songsOf = (list: string[]) =>
        list
          .map((id) => items.get(id))
          .filter((song): song is BaseItemDto => isSong(song));
      const songs = songsOf(ids);
      if (isAdd) await commandBefore;
      if (isDropped()) return null;

      if (isAdd) {
        const { kind, live, state } = session.getSnapshot();
        const isIdle = !live || state === "ended" || state === "error";
        const isVideoOpen = isVideoSessionOpen();
        // Added to a book, songs replace it and start: not under a video.
        if (isVideoOpen && kind === "book") return null;
        if (isVideoOpen || (!isIdle && kind === "music")) {
          if (isNext) content.playNext(songs);
          else content.addToQueue(songs);
          return null;
        }
        choosePlay();
      } else if (isVideoSessionOpen()) {
        await dismissNativePlayer();
        await waitForClosingNativePlayer();
        if (isDropped()) return null;
      }
      const at = Number(command.StartIndex);
      await content.start(songs, {
        index: ids[at] === req.itemId ? songsOf(ids.slice(0, at)).length : 0,
        startSeconds: ticksToSecondsExact(req.playbackPositionTicks),
        // The other client shows the queue in the order it sent.
        shuffled: false,
      });
      return null;
    } catch (error) {
      logAndCaptureError("Playing a remote queue failed", error);
      return null;
    } finally {
      stop.end();
    }
  };

  return (command: unknown, subscribe: Subscribe) => {
    const req = parseRemotePlayCommand(command);
    if (!req) return Promise.resolve(null);
    const taken = take(
      command as Record<string, unknown>,
      req,
      subscribe,
      lastCommand,
    );
    lastCommand = taken;
    return taken;
  };
};

let receive: ReturnType<typeof createRemotePlay> | undefined;

/**
 * The app's reader of "Play" commands: null once there is nothing left for the video player to do. A SyncPlay group
 * takes the item itself, and the TV has no music player, so neither reads it first.
 */
export const receiveRemotePlay = async (
  command: unknown,
  subscribe: Subscribe,
  inGroup = false,
): Promise<RemoteVideo | null> => {
  if (Platform.isTV || inGroup) {
    const req = chooseRemotePlay(command);
    return req && { req };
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
  return receive(command, subscribe);
};
