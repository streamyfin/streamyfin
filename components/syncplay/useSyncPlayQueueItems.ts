import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useCallback, useEffect, useState } from "react";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { syncPlayLookupKey } from "@/utils/syncplay/queueItems";

/**
 * The videos behind the group's queue, by media id. The queue itself only
 * carries ids: titles and posters come from the library.
 */
export function useSyncPlayQueueItems() {
  const { playlist, connected, resolveVideos } = useSyncPlay();
  const [items, setItems] = useState<Record<string, BaseItemDto>>({});
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ids = syncPlayLookupKey(playlist);

  // biome-ignore lint/correctness/useExhaustiveDependencies(attempt): attempt is the retry button
  useEffect(() => {
    let active = true;
    if (!ids) setItems({});
    setFailed(false);
    if (ids && connected) {
      void resolveVideos(ids.split(","))
        .then((resolved) => {
          if (active)
            setItems(
              Object.fromEntries(resolved.map((item) => [item.Id, item])),
            );
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    }
    return () => {
      active = false;
    };
  }, [ids, connected, resolveVideos, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { items, failed, retry };
}
