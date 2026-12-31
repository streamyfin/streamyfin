import { useRemoteTarget } from "@/modules/mpv-player/src/cast";
import { useDownload } from "@/providers/DownloadProvider";
import { resolvePlay } from "@/utils/cast/playTarget";

/**
 * Whether Play can open the item's download, whose position is the item's and not that of a version picked on the
 * page. A TV plays that version, from the server.
 */
export const useOpensDownload = (
  itemId: string | undefined,
  offline: boolean,
): boolean => {
  const { getDownloadedItemById } = useDownload();
  const target = useRemoteTarget();
  const playsHere =
    resolvePlay({ target, offline, longPress: false }).where === "here";
  return playsHere && !!itemId && !!getDownloadedItemById(itemId);
};
