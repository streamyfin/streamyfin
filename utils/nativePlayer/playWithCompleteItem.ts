import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { PLAY_ITEM_WAIT_LIMIT } from "@/constants/Playback";
import { isLatestPlayChoice } from "@/utils/cast/playTarget";
import type { PlayRequest } from "@/utils/nativePlayer/playRequest";

type PlayMedia = (
  request: PlayRequest,
  options: { item: BaseItemDto; itemIsComplete?: boolean },
) => Promise<boolean>;

/**
 * Plays with the page's item. Pressed before the complete item arrived, it waits for it so the player does not
 * fetch it again; a wait that fails or lasts past PLAY_ITEM_WAIT_LIMIT plays without it, and the player fetches the
 * item itself and reports its own error. A download plays with the item it was saved with, never the page's.
 * `choice` is the play choice the press holds: a newer one while waiting keeps its place, and this press goes
 * quietly (true). So does one whose page closed meanwhile (`pageIsOpen`), or the player would open over the
 * screen the user went back to.
 */
export const playWithCompleteItem = async (
  playMedia: PlayMedia,
  request: PlayRequest,
  page: {
    item: BaseItemDto;
    itemIsComplete?: boolean;
    loadCompleteItem?: () => Promise<BaseItemDto | null>;
  },
  choice: number,
  pageIsOpen: () => boolean,
): Promise<boolean> => {
  const { item, itemIsComplete, loadCompleteItem } = page;
  if (request.offline) return playMedia(request, { item });
  if (itemIsComplete || !loadCompleteItem) {
    return playMedia(request, { item, itemIsComplete });
  }
  let complete: BaseItemDto | null = null;
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    complete = await Promise.race([
      loadCompleteItem(),
      new Promise<null>((resolve) => {
        limit = setTimeout(() => resolve(null), PLAY_ITEM_WAIT_LIMIT);
      }),
    ]);
  } catch {
    // The player fetches the item itself and reports its own error.
  } finally {
    clearTimeout(limit);
  }
  if (!isLatestPlayChoice(choice) || !pageIsOpen()) return true;
  return complete
    ? playMedia(request, { item: complete, itemIsComplete: true })
    : playMedia(request, { item });
};
