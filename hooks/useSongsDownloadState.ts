import { useMemo, useSyncExternalStore } from "react";
import { watchSongsDownload } from "@/utils/music/songDownloads";

/** How far the user's download of one song, or of a list of them, got. */
export const useSongsDownloadState = (
  songs: string | null | undefined | readonly { Id?: string | null }[],
) => {
  const watched = useMemo(
    () =>
      watchSongsDownload(
        typeof songs === "string"
          ? [songs]
          : (songs ?? []).flatMap((song) => song.Id ?? []),
      ),
    [songs],
  );
  return useSyncExternalStore(watched.subscribe, watched.getSnapshot);
};
