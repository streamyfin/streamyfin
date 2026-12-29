import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { AudioEngineTrack } from "@/modules/mpv-player/src/audio/Audio.types";
import { getJellyfinHeadersForUrl } from "@/utils/customHeaders";
import { getItemImageUrl } from "./getItemImageUrl";

/** Physical pixels, fixed: the lock screen and notification pick their own size. */
const ARTWORK_SIZE_PX = 512;

/** The cover the lock screen shows for a track, with the headers it is fetched with. */
export const trackArtwork = (
  api: Api | null | undefined,
  item: BaseItemDto | null | undefined,
): Pick<AudioEngineTrack, "artworkUrl" | "artworkHeaders"> => {
  const artworkUrl =
    getItemImageUrl(api, item, "album", {
      width: ARTWORK_SIZE_PX,
      height: ARTWORK_SIZE_PX,
      pixels: true,
    }) ?? undefined;
  return {
    artworkUrl,
    artworkHeaders: getJellyfinHeadersForUrl(artworkUrl, api?.basePath),
  };
};
