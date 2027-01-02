import { useAtomValue } from "jotai";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  audioStorageEvents,
  getAudioStorageRevision,
  getSongDownloads,
} from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { logAndCaptureError } from "@/utils/log";
import { albumDownloads } from "@/utils/music/songDownloads";
import { fetchUnknownSongDownloads } from "@/utils/music/trackDownloads";

const subscribe = (listener: () => void) => {
  audioStorageEvents.on("changed", listener);
  return () => {
    audioStorageEvents.off("changed", listener);
  };
};

/** The music on the phone and on its way, by album, for the server signed in to. */
export const useAlbumDownloads = () => {
  const user = useAtomValue(userAtom);
  const revision = useSyncExternalStore(subscribe, getAudioStorageRevision);
  // biome-ignore lint/correctness/useExhaustiveDependencies(revision): a new revision reads the storage again
  return useMemo(
    () => albumDownloads(getSongDownloads(), user?.ServerId),
    [revision, user?.ServerId],
  );
};

/**
 * Asks the server once what the songs are that were downloaded before the app
 * kept it: until then the downloads screen cannot list them.
 */
export const useNameOldSongDownloads = () => {
  const api = useAtomValue(apiAtom);
  const userId = useAtomValue(userAtom)?.Id;
  useEffect(() => {
    if (!api || !userId) return;
    fetchUnknownSongDownloads(api, userId).catch((error) =>
      logAndCaptureError("Reading the downloaded songs failed", error),
    );
  }, [api, userId]);
};
