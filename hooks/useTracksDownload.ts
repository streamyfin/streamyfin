import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useSongsDownloadState } from "@/hooks/useSongsDownloadState";
import { audioStorageEvents } from "@/providers/AudioStorage";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { logAndCaptureError } from "@/utils/log";
import {
  downloadSongs,
  songsDownloadError,
} from "@/utils/music/trackDownloads";

/**
 * The download button of an album or a playlist. Only the user's own downloads
 * count: a song fetched ahead is in the cache, which drops it later.
 */
export const useTracksDownload = (tracks: BaseItemDto[] | undefined) => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { t } = useTranslation();
  const { isDownloaded, isDownloading, hasMissing, percent } =
    useSongsDownloadState(tracks);
  // The songs start one after the other: between two, none may be on its way.
  const [isStarting, setIsStarting] = useState(false);
  // One song downloading by itself leaves the button free for the others. After a
  // press on it, those the server only transcodes stay missing: it is busy all the same.
  const [isAsked, setIsAsked] = useState(false);
  if (isAsked && !isStarting && !isDownloading) setIsAsked(false);
  // A song that failed is missing for another reason: the button is free for it
  // at once, not only when the last of the others has arrived.
  useEffect(() => {
    if (!isAsked) return;
    const onError = ({ itemId }: { itemId: string }) => {
      if (tracks?.some((track) => track.Id === itemId)) setIsAsked(false);
    };
    audioStorageEvents.on("error", onError);
    return () => {
      audioStorageEvents.off("error", onError);
    };
  }, [isAsked, tracks]);

  const download = useCallback(async () => {
    if (!tracks || !api || !user?.Id || isStarting) return;
    setIsStarting(true);
    setIsAsked(true);
    try {
      const result = await downloadSongs(api, user.Id, tracks);
      const error = songsDownloadError(result);
      if (error) toast.error(t(error));
      if (result.failed > 0) setIsAsked(false);
    } catch (error) {
      logAndCaptureError("Starting a music download failed", error);
      toast.error(t("home.downloads.toasts.download_failed"));
    }
    setIsStarting(false);
  }, [tracks, api, user?.Id, isStarting, t]);

  return {
    isDownloaded,
    isDownloading: isStarting || (isDownloading && (isAsked || !hasMissing)),
    percent,
    download,
  };
};
