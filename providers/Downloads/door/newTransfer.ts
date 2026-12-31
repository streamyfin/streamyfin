import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import { BITRATES, type Bitrate } from "@/constants/Playback";
import { getOrSetDeviceId } from "@/utils/device";
import { estimateDownloadActivitySize } from "@/utils/downloadSize";
import { writeErrorLog } from "@/utils/log";
import { buildDownloadActivityMetadata } from "../liveActivity";
import type { DoorContext } from "./context";
import type { Transfer } from "./transferStore";

interface NewTransfer {
  /** As the server gave it: a path is on the connected one. */
  url: string;
  item: BaseItemDto;
  mediaSource: MediaSourceInfo;
  /** Undefined for the original. */
  bitrate: number | undefined;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
}

const bitrateOf = (value: number | undefined): Bitrate =>
  BITRATES.find((bitrate) => bitrate.value === value) ?? {
    key: String(value),
    value,
  };

/** What native needs to download a title, with the text of its Live Activity. */
export async function newTransfer(
  { url, item, mediaSource, bitrate, ...streams }: NewTransfer,
  { api, t }: DoorContext,
): Promise<Transfer> {
  const transfer: Transfer = {
    url: url.startsWith("/") ? `${api?.basePath ?? ""}${url}` : url,
    deviceId: getOrSetDeviceId(),
    maxBitrate: bitrateOf(bitrate),
    ...streams,
  };
  if (!api) return transfer;
  try {
    transfer.activityMetadata = await buildDownloadActivityMetadata({
      item,
      api,
      t,
      estimatedTotalBytes: estimateDownloadActivitySize(
        mediaSource,
        bitrate,
        mediaSource.RunTimeTicks ?? item.RunTimeTicks,
      ),
    });
  } catch (error) {
    // A picture that cannot be staged: the title downloads all the same.
    writeErrorLog("Could not prepare the activity of a download", error);
  }
  return transfer;
}
