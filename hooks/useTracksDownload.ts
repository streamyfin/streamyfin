import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  audioStorageEvents,
  isPermanentDownloading,
  isPermanentlyDownloaded,
} from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { downloadTrackPermanently } from "@/utils/music/trackDownloads";

/**
 * The download button of an album or a playlist. Only the user's own downloads
 * count: a song fetched ahead is in the cache, which drops it later.
 */
export const useTracksDownload = (tracks: BaseItemDto[] | undefined) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const [isDownloading, setIsDownloading] = useState(false);

  // A download is only started below: its file arrives later, or goes, with an event.
  const [storageVersion, setStorageVersion] = useState(0);
  useEffect(() => {
    const reread = ({ itemId }: { itemId: string }) => {
      if (tracks?.some((track) => track.Id === itemId))
        setStorageVersion((version) => version + 1);
    };
    audioStorageEvents.on("complete", reread);
    audioStorageEvents.on("error", reread);
    audioStorageEvents.on("removed", reread);
    return () => {
      audioStorageEvents.off("complete", reread);
      audioStorageEvents.off("error", reread);
      audioStorageEvents.off("removed", reread);
    };
  }, [tracks]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(storageVersion): a new storageVersion reads the phone's storage again
  const isDownloaded = useMemo(
    () =>
      !!tracks?.length &&
      tracks.every((track) => isPermanentlyDownloaded(track.Id)),
    [tracks, storageVersion],
  );

  // Every song still missing is on its way: nothing is left to ask for.
  const isArriving =
    !isDownloaded &&
    !!tracks?.length &&
    tracks.every(
      (track) =>
        isPermanentlyDownloaded(track.Id) || isPermanentDownloading(track.Id),
    );

  const download = useCallback(async () => {
    if (!tracks || !api || !user?.Id || isDownloading) return;
    setIsDownloading(true);
    try {
      for (const track of tracks) {
        if (!track.Id || isPermanentlyDownloaded(track.Id)) continue;
        await downloadTrackPermanently(api, user.Id, track.Id);
      }
    } catch {
      // Silent fail
    }
    setIsDownloading(false);
  }, [tracks, api, user?.Id, isDownloading]);

  return {
    isDownloaded,
    isDownloading: isDownloading || isArriving,
    download,
  };
};
