import type {
  BaseItemDto,
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi, getSubtitleApi } from "@jellyfin/sdk/lib/utils/api";
import { isAxiosError } from "axios";
import type { TFunction } from "i18next";
import type { createStore } from "jotai";
import {
  REMOTE_SUBTITLE_POLL_ATTEMPTS,
  REMOTE_SUBTITLE_POLL_MS,
} from "@/constants/RemotePlayer";
import type { SubtitleSearchResult } from "@/hooks/useRemoteSubtitles";
import {
  type RemoteTarget,
  reloadOnReceiver,
  remotePlayback,
} from "@/modules/mpv-player/src/cast";
import { updateNativePlayerSubtitleSearch } from "@/modules/mpv-player/src/NativePlayerPresentation";
import { playOn } from "@/services/playOn";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { remotePlayAtom } from "@/utils/atoms/remotePlayer";
import { receiverNameFor } from "@/utils/cast/jellyfinReceiver";
import { describeErrorForLog } from "@/utils/describeErrorForLog";
import {
  SubtitleSearchNotAllowedError,
  subtitleSearchErrorMessage,
} from "@/utils/jellyfin/subtitleSearchAccess";
import { writeErrorLog } from "@/utils/log";
import {
  jellyfinToResult,
  mapSearchResults,
} from "@/utils/subtitles/subtitleSearchResults";
import { mediaSourceOf } from "./buildRemotePlayerConfig";

interface SearchDeps {
  store: Pick<ReturnType<typeof createStore>, "get" | "set">;
  t: () => TFunction;
  target: () => RemoteTarget | null;
}

/**
 * A stream as itself, whatever index it has: Jellyfin lists external subtitles first, in file order, and numbers
 * every stream again when it reads the item again, so a saved file can take the index an older track had. An external
 * one is its file; an embedded one, or a file the server does not name, what describes it.
 */
const streamKey = (stream: MediaStream) =>
  stream.IsExternal && stream.Path
    ? `file:${stream.Path}`
    : [
        stream.Type,
        stream.IsExternal ? "external" : "embedded",
        stream.Language,
        stream.Codec,
        stream.Title,
        stream.Channels,
        stream.IsForced,
        stream.IsHearingImpaired,
      ].join("|");

const subtitleKeys = (source: MediaSourceInfo | null) =>
  source?.MediaStreams?.filter((s) => s.Type === "Subtitle").map(streamKey) ??
  [];

/**
 * The stream at this index in `from`, as `to` numbers it: the same one, told from those alike by its rank among
 * them. Undefined when `to` does not list it.
 */
const sameStreamIndex = (
  from: MediaSourceInfo | null,
  to: MediaSourceInfo | null,
  index: number,
): number | undefined => {
  const streams = from?.MediaStreams ?? [];
  const stream = streams.find((s) => s.Index === index);
  if (!stream) return undefined;
  const key = streamKey(stream);
  const rank = streams.filter((s) => streamKey(s) === key).indexOf(stream);
  return to?.MediaStreams?.filter((s) => streamKey(s) === key)[rank]?.Index;
};

/**
 * The remote player's subtitle search: the server searches and downloads (the phone's own lookup adds a file to a
 * local player, which the TV has none of), then the TV plays the item again where it is with the new subtitle.
 * Only the newest search answers; a download whose item the TV no longer plays applies nothing.
 */
export const remoteSubtitleSearch = (deps: SearchDeps) => {
  let searches = 0;
  let shown: { itemId: string; results: SubtitleSearchResult[] } | null = null;
  // Bumped when the remote player closes: an answer for a closed screen would land on a later player's sheet.
  let life = 0;
  const say = async (
    at: number,
    state: Parameters<typeof updateNativePlayerSubtitleSearch>[0],
  ) => {
    if (at === life) await updateNativePlayerSubtitleSearch(state);
  };

  // A failure over the list still shown, as the local player says it.
  const failed = (at: number, message: string) =>
    say(at, {
      status: "results",
      results: mapSearchResults(shown?.results ?? []),
      errorMessage: message,
    });

  const search = async (language: string) => {
    const asked = ++searches;
    const at = life;
    const api = deps.store.get(apiAtom);
    const itemId = deps.store.get(remotePlayAtom)?.play.item.Id;
    if (!api || !itemId) {
      await say(at, { status: "idle", results: [] });
      return;
    }
    try {
      const { data } = await getSubtitleApi(api).searchRemoteSubtitles({
        itemId,
        language,
      });
      if (asked !== searches) return;
      shown = { itemId, results: (data ?? []).map(jellyfinToResult) };
      await say(at, {
        status: "results",
        results: mapSearchResults(shown.results),
      });
    } catch (error) {
      if (asked !== searches) return;
      // The stored policy can be older than the server's.
      const refused = isAxiosError(error) && error.response?.status === 403;
      await say(at, {
        status: "error",
        results: [],
        // No lookup of the phone's here: the server is the only source.
        errorMessage: subtitleSearchErrorMessage(
          refused ? new SubtitleSearchNotAllowedError() : error,
          false,
          deps.t(),
        ),
      });
    }
  };

  /** The item once the server lists a subtitle it did not have, with that subtitle's index; null past the polls. */
  const waitForNewSubtitle = async (
    itemId: string,
    language: string,
    before: readonly string[],
    mediaSourceId: string | undefined,
  ): Promise<{ item: BaseItemDto; index: number } | null> => {
    for (let attempt = 0; attempt < REMOTE_SUBTITLE_POLL_ATTEMPTS; attempt++) {
      await new Promise((resolve) =>
        setTimeout(resolve, REMOTE_SUBTITLE_POLL_MS),
      );
      const api = deps.store.get(apiAtom);
      if (!api) return null;
      const item = await getLibraryApi(api)
        .getItem({ itemId, userId: deps.store.get(userAtom)?.Id })
        .then(({ data }) => data)
        .catch(() => null);
      const source = item
        ? mediaSourceOf({ item, positionTicks: 0, mediaSourceId })
        : null;
      // Each subtitle the item had accounts for one listed now; what is left over is new.
      const left = [...before];
      const fresh = source?.MediaStreams?.filter((s) => {
        if (s.Type !== "Subtitle") return false;
        const had = left.indexOf(streamKey(s));
        if (had < 0) return true;
        left.splice(had, 1);
        return false;
      });
      const match = fresh?.find((s) => s.Language === language) ?? fresh?.[0];
      if (item && match?.Index != null) return { item, index: match.Index };
    }
    return null;
  };

  const download = async (resultId: string) => {
    const at = life;
    const result = shown?.results.find((r) => r.id === resultId);
    const held = deps.store.get(remotePlayAtom);
    const api = deps.store.get(apiAtom);
    if (!result || !shown || !api || held?.play.item.Id !== shown.itemId) {
      await say(at, { status: "idle", results: [] });
      return;
    }
    const { itemId } = shown;
    try {
      await getSubtitleApi(api).downloadRemoteSubtitles({
        itemId,
        subtitleId: result.id,
      });
    } catch (error) {
      writeErrorLog(
        "The server could not download the subtitle",
        describeErrorForLog(error),
      );
      await failed(at, deps.t()("player.search_failed"));
      return;
    }
    const found = await waitForNewSubtitle(
      itemId,
      result.language,
      subtitleKeys(mediaSourceOf(held.play)),
      held.play.mediaSourceId,
    );
    if (!found) {
      // Downloaded, but not listed yet: reloading into the old selection would not be a success.
      await failed(at, deps.t()("player.subtitle_apply_failed"));
      return;
    }
    // The TV moved on, or the screen closed, while the server saved the file. The sheet shows the download in
    // progress since the tap: every way out answers it.
    const now = deps.store.get(remotePlayAtom);
    const userId = deps.store.get(userAtom)?.Id;
    const remote = deps.target();
    const current = deps.store.get(apiAtom);
    if (
      now?.play.item.Id !== itemId ||
      remotePlayback().itemId !== itemId ||
      !current?.accessToken ||
      !userId ||
      !remote
    ) {
      await failed(at, deps.t()("player.subtitle_apply_failed"));
      return;
    }
    // The saved file went first, so the audio the TV plays has a new index too: the reload names it, or the TV would
    // take the track that index named before.
    const audioStreamIndex = sameStreamIndex(
      mediaSourceOf(now.play),
      mediaSourceOf({ ...now.play, item: found.item }),
      remotePlayback().audioIndex,
    );
    // The menus take the new subtitle from the item read again; it is checked once the TV reports it.
    deps.store.set(remotePlayAtom, {
      ...now,
      play: { ...now.play, item: found.item },
    });
    // Named as the load named the TV, with the end of its id when its name cleans to nothing.
    const receiverName = receiverNameFor({
      friendlyName: remote.name,
      deviceId: remote.id,
    });
    try {
      // No cap named: the TV keeps the quality it plays at.
      const reloaded =
        remote.kind === "playon"
          ? await playOn.reload({
              subtitleIndex: found.index,
              audioIndex: audioStreamIndex,
            })
          : await reloadOnReceiver(
              {
                serverAddress: current.basePath,
                accessToken: current.accessToken,
                userId,
                ...(receiverName ? { receiverName } : {}),
                ...(remote.id ? { receiverId: remote.id } : {}),
              },
              {
                subtitleStreamIndex: found.index,
                ...(audioStreamIndex != null ? { audioStreamIndex } : {}),
              },
            );
      // Nothing of ours loaded (stopped from the TV), a PlayNow refused or replaced: the TV did not play it.
      if (reloaded.outcome !== "loaded") {
        writeErrorLog("The TV did not play the downloaded subtitle", reloaded);
        await failed(at, deps.t()("player.subtitle_apply_failed"));
        return;
      }
    } catch (error) {
      writeErrorLog("The TV could not play the downloaded subtitle", error);
      await failed(at, deps.t()("player.subtitle_apply_failed"));
      return;
    }
    await say(at, { status: "applied", results: [] });
  };

  const close = () => {
    life += 1;
    shown = null;
  };

  return { search, download, close };
};
