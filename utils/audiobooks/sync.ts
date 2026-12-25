import type { Api } from "@jellyfin/sdk";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import { AUDIOBOOK_SYNC_MAX_SENDS } from "@/constants/Audiobooks";
import { secondsToTicksExact } from "@/utils/audiobooks/books";
import {
  getAllLocalProgress,
  getLocalProgress,
  setLocalProgress,
} from "@/utils/audiobooks/storage";

/**
 * Tells the server the positions saved while it could not be reached, the
 * old book player's rules moved out of React so the audio session's provider
 * can run them too.
 */
export const sendPendingBookSaves = async (api: Api, account: string) => {
  const pending = getAllLocalProgress(account).filter(
    (entry) => entry.pendingSyncItemId,
  );
  for (const { bookId } of pending) {
    // Read as it is now: a request out for another book may have let it be
    // saved again. A save made while a request was out is newer: it is sent
    // in turn, still pending only if the book stayed in that part. Left
    // pending online, it would go out at the next reconnection, over what
    // another device played since.
    let entry = getLocalProgress(account, bookId);
    for (
      let sends = 0;
      entry?.pendingSyncItemId && sends < AUDIOBOOK_SYNC_MAX_SENDS;
      sends += 1
    ) {
      try {
        await getSessionApi(api).reportPlaybackStopped({
          playbackStopInfo: {
            ItemId: entry.pendingSyncItemId,
            PositionTicks: secondsToTicksExact(entry.partPosition),
          },
        });
      } catch {
        // Tried again the next time the server comes back.
        break;
      }
      const now = getLocalProgress(account, entry.bookId);
      if (now?.updatedAt === entry.updatedAt) {
        setLocalProgress(account, {
          ...now,
          pendingSyncItemId: null,
          // This very save, a place picked in it included, was sent.
          pickedAt: null,
          told: {
            partIndex: entry.partIndex,
            partPosition: entry.partPosition,
          },
        });
        break;
      }
      entry = now;
    }
  }
  return pending.length > 0;
};
