import { DOWNLOAD_PENDING_CARRIED_KEY } from "@/constants/Downloads";
import { isUrlForBaseUrl } from "@/utils/customHeaders";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import {
  getPendingDownload,
  getPendingDownloads,
  type PendingDownload,
  pendingDownloadFileUri,
} from "../pendingDownloads";
import {
  FILE_MISSING_ERROR,
  isFinished,
  toRecord,
} from "../store/downloadedItem";
import { getRecord, listRecords, putRecord, putRequest } from "../store/store";
import type { DownloadRecord, DownloadRequest } from "../store/types";
import type { DoorContext } from "./context";
import { putTransfer, type Transfer } from "./transferStore";

export interface CarryOverPendingResult {
  read: number;
  created: number;
  /** Titles the store already had, here or on their way. */
  skipped: number;
  /** Entries too damaged to say what to download, or where to. */
  invalid: number;
}

type Session = Pick<DoorContext, "api" | "userId">;

interface Carried {
  request: DownloadRequest;
  transfer: Transfer;
  record: DownloadRecord;
}

const isCarriedOver = (): boolean =>
  storage.getBoolean(DOWNLOAD_PENDING_CARRIED_KEY) === true;

/** Whether the previous version of the app asked for it, and the store does not have it yet. */
export const isLeftToCarryOver = (itemId: string): boolean =>
  !isCarriedOver() && getPendingDownload(itemId) !== undefined;

/** What the store keeps of a waiting download. Writes nothing. Throws for a damaged one. */
function convert(pending: PendingDownload, { api, userId }: Session): Carried {
  const { itemId, inputUrl, mediaSource, maxBitrate } = pending;
  if (!itemId || !inputUrl) throw new Error("It has no item or no address");
  const audioStreamIndex = pending.audioStreamIndex ?? 0;
  const subtitleStreamIndex = pending.subtitleStreamIndex ?? -1;
  const isTranscoded = !!mediaSource.TranscodingUrl;
  const { record, request } = toRecord(
    {
      item: pending.item,
      mediaSource,
      trickPlayData: pending.trickPlayData,
      introSegments: pending.introSegments,
      creditSegments: pending.creditSegments,
      recapSegments: pending.recapSegments,
      commercialSegments: pending.commercialSegments,
      previewSegments: pending.previewSegments,
      // Its old name: native knows the transfer by the file it writes to.
      videoFilePath: pendingDownloadFileUri(pending),
      videoFileSize: 0,
      userData: { audioStreamIndex, subtitleStreamIndex, isTranscoded },
    },
    itemId,
    // Its own time, so that a run after a cut one writes the same again.
    Date.parse(pending.enqueuedAt) || Date.now(),
  );
  const isOnServer = !!api && isUrlForBaseUrl(inputUrl, api.basePath);
  return {
    request: {
      ...request,
      serverId: isOnServer ? (pending.item.ServerId ?? undefined) : undefined,
      userId: isOnServer ? userId : undefined,
      quality: { bitrate: maxBitrate?.value, original: !isTranscoded },
    },
    transfer: {
      url: inputUrl,
      // Without its task: Android numbers them again in each process, so a cancel by the old
      // number could stop another title. The comparison with native notes the one it has now.
      hasContentLength: pending.hasContentLength,
      deviceId: pending.deviceId,
      maxBitrate,
      audioStreamIndex: pending.audioStreamIndex,
      subtitleStreamIndex: pending.subtitleStreamIndex,
      activityMetadata: pending.activityMetadata,
    },
    // `toRecord` is made for a finished download, and reads its state off the disk.
    record: { ...record, state: "queued", lastError: undefined },
  };
}

/**
 * Whether the store needs nothing of it: the title is here, or on its way in any version, as only
 * one can be. One whose file went missing was being downloaded again.
 */
function isInStore({ id, itemId }: DownloadRecord): boolean {
  const existing = getRecord(id);
  if (existing && existing.lastError?.code !== FILE_MISSING_ERROR) return true;
  return listRecords().some(
    (record) => record.itemId === itemId && !isFinished(record),
  );
}

/**
 * Brings the downloads the previous version had not finished into the store, once. Undefined when
 * that is done already.
 *
 * It has to run before the comparison with native, which then says where each one really is.
 *
 * Their file is only read: it stays for a return to that version, until a sign-out drops it. Throws when the storage refuses
 * a write. Nothing is marked as done then, and the next run skips the titles that made it.
 */
export function carryOverPending(
  context: Session,
): CarryOverPendingResult | undefined {
  if (isCarriedOver()) return undefined;
  const counts = { read: 0, created: 0, skipped: 0, invalid: 0 };

  for (const pending of getPendingDownloads()) {
    counts.read++;
    let carried: Carried;
    try {
      carried = convert(pending, context);
    } catch (error) {
      writeErrorLog("Could not carry over a waiting download", error);
      counts.invalid++;
      continue;
    }

    const { request, transfer, record } = carried;
    if (isInStore(record)) {
      counts.skipped++;
      continue;
    }
    const wantedBy = getRecord(record.id)?.wantedBy ?? [];
    putRequest(request);
    putTransfer(record.id, transfer);
    // Last: it is what the next run looks for.
    putRecord({
      ...record,
      wantedBy: [...new Set([...wantedBy, ...record.wantedBy])],
    });
    counts.created++;
  }

  storage.set(DOWNLOAD_PENDING_CARRIED_KEY, true);
  writeInfoLog("Carried waiting downloads over to the new store", counts);
  return counts;
}
