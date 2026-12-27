import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { isAxiosError } from "axios";
import { RECEIVER_ITEM_LOOKUP_TIMEOUT_MS } from "@/constants/Cast";
import type { RemotePlaybackState } from "@/modules/mpv-player/src/cast/Cast.types";
import { writeErrorLog } from "@/utils/log";

/**
 * What the TV plays, as this account's server sees it: an item it returns (`music` when it is audio), media it does
 * not know (`foreign`, with what the TV says of it), an item it could not be asked about (`unread`, shown as foreign
 * until it answers), or nothing.
 */
export type RemoteItem =
  | { kind: "known"; item: BaseItemDto }
  | { kind: "music"; item: BaseItemDto }
  | {
      kind: "foreign";
      /** The receiver's item id, when it names one this server refused. */
      itemId: string | null;
      title: string | null;
      imageUrl: string | null;
    }
  | {
      kind: "unread";
      itemId: string;
      title: string | null;
      imageUrl: string | null;
    }
  | { kind: "nothing" };

/** The answers that say the id is not this server's: Jellyfin 10.11, 12.4 and 13 send 404 for another server's id
 * and 400 for one that is no Jellyfin id, and 403 refuses it. */
const NOT_THIS_SERVERS = new Set([400, 403, 404]);

const foreign = (state: RemotePlaybackState): RemoteItem => ({
  kind: "foreign",
  itemId: state.itemId,
  title: state.title,
  imageUrl: state.imageUrl,
});

/**
 * Asks this account's server for the item the TV plays. The receiver's item id does not say which server sent it, so
 * an id the server refuses or cannot find is another server's: foreign, like media without one. A read that failed
 * otherwise says nothing of whose it is: unread.
 */
export const resolveRemoteItem = async (
  deps: { api: Api; userId: string },
  state: RemotePlaybackState,
): Promise<RemoteItem> => {
  if (!state.connected) return { kind: "nothing" };
  const { itemId } = state;
  if (!itemId) return state.foreign ? foreign(state) : { kind: "nothing" };
  try {
    const { data: item } = await getLibraryApi(deps.api).getItem(
      { itemId, userId: deps.userId },
      { timeout: RECEIVER_ITEM_LOOKUP_TIMEOUT_MS },
    );
    return item.MediaType === "Audio"
      ? { kind: "music", item }
      : { kind: "known", item };
  } catch (error) {
    writeErrorLog("The server did not return the item the TV plays", error);
    const answered = isAxiosError(error) ? error.response?.status : undefined;
    if (answered !== undefined && NOT_THIS_SERVERS.has(answered))
      return foreign(state);
    return {
      kind: "unread",
      itemId,
      title: state.title,
      imageUrl: state.imageUrl,
    };
  }
};
