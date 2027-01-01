import type {
  BaseItemDto,
  MediaSourceInfo,
} from "@jellyfin/sdk/lib/generated-client/models";
import type { Bitrate } from "@/components/BitrateSelector";
import { DOWNLOAD_QUEUE_PAUSED_KEY } from "@/constants/Downloads";
import type { PickedTracks } from "@/utils/downloads/recordedTracks";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { downloadAdditionalAssets } from "../additionalDownloads";
import { engineResume } from "../engine/resume";
import { canRetry, nextRecord, settleNetwork } from "../engine/transitions";
import { deleteRecordFiles } from "../fileOperations";
import { removePendingDownloadOf } from "../pendingDownloads";
import { isFinished, toRecord } from "../store/downloadedItem";
import { extensionFor, recordId, resolveFileUri } from "../store/files";
import {
  deleteRecord,
  deleteRequest,
  getRecord,
  getRequest,
  isRequestSaved,
  listRecords,
  putRecord,
  putRequest,
} from "../store/store";
import type { DownloadRecord, DownloadRequest } from "../store/types";
import {
  attachRequest,
  detachRequest,
  isWanted,
  listUnwantedRecords,
} from "../store/wants";
import type { DownloadedItem } from "../types";
import { mediaFileName } from "../utils";
import { serverAddress, withoutToken } from "./address";
import { type DoorContext, isOfAccount, recordContext } from "./context";
import { isTranscoded } from "./handOver";
import {
  forgetKeptBytes,
  giveToNative,
  type HandOverOutcome,
  pauseInNative,
  queueFromItsEnd,
  stopInNative,
} from "./nativeQueue";
import { newTransfer } from "./newTransfer";
import { deleteTransfer, putTransfer } from "./transferStore";

export interface RequestDownloadInput {
  url: string;
  item: BaseItemDto;
  mediaSource: MediaSourceInfo;
  maxBitrate: Bitrate;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  pickedTracks?: PickedTracks;
  saveImage: (itemId: string, url?: string) => Promise<void>;
  saveSeriesImage: (item: BaseItemDto) => Promise<void>;
  /** The title is in the store, and native, which can take a while to answer, does not have it. */
  onSaved?: () => void;
}

export type RequestOutcome =
  | HandOverOutcome
  /**
   * `already`: here, or on its way. `paused`: it starts with the rest of the queue. `left`: its
   * account left while it was prepared, and it waits for that one.
   */
  | { outcome: "already" | "paused" | "left" };

/**
 * The titles asked for whose record is not saved yet, by item id: their subtitles and trickplay
 * sheets are being written. It keeps a second start of the same item out, and it is what a cancel
 * marks, as there is no record for it to remove.
 */
interface Start {
  recordId: string;
  requestId: string;
  serverUrl?: string;
  /** Aborted once the account that asked has left. */
  signal?: AbortSignal;
  cancelled: boolean;
}
const starts = new Map<string, Start>();

export function cancelStarts(matches: (start: Start) => boolean): void {
  for (const [itemId, start] of starts) {
    if (!matches(start)) continue;
    start.cancelled = true;
    // Out right away: the item can be asked for again before the start notices.
    starts.delete(itemId);
  }
}

/** Whether the user paused the queue. It holds until they resume it, the app closed or not. */
export const isQueuePaused = (): boolean =>
  storage.getBoolean(DOWNLOAD_QUEUE_PAUSED_KEY) === true;

/**
 * The download to go on from, failed or left by another account: only two originals of one version
 * are the same bytes.
 */
function resumableFrom(
  record: DownloadRecord | undefined,
  mediaSource: MediaSourceInfo,
): DownloadRecord | undefined {
  if (
    !record ||
    isFinished(record) ||
    (record.state === "failed" && !canRetry(record)) ||
    isTranscoded(record) ||
    mediaSource.TranscodingUrl
  ) {
    return undefined;
  }
  return record;
}

interface Wanted {
  record: DownloadRecord;
  request: DownloadRequest;
}

function wantedFrom(
  { item, mediaSource, maxBitrate, ...input }: RequestDownloadInput,
  itemId: string,
  videoFileName: string,
  { userId, serverId, serverUrl, api }: DoorContext,
  assets: Partial<DownloadedItem> = {},
): Wanted {
  const { record, request } = toRecord(
    {
      item,
      mediaSource,
      ...assets,
      videoFilePath: resolveFileUri({
        location: "internal",
        relativePath: videoFileName,
      }),
      videoFileSize: 0,
      userData: {
        audioStreamIndex: input.audioStreamIndex ?? 0,
        subtitleStreamIndex: input.subtitleStreamIndex ?? -1,
        isTranscoded: !!mediaSource.TranscodingUrl,
        pickedTracks: input.pickedTracks,
      },
    },
    itemId,
    Date.now(),
  );
  return {
    // `toRecord` is made for a finished download, and reads its state off the disk.
    record: { ...record, state: "queued", lastError: undefined },
    request: {
      ...request,
      serverId: item.ServerId ?? serverId,
      serverUrl: serverUrl && serverAddress(serverUrl),
      userId: api ? userId : undefined,
      quality: {
        bitrate: maxBitrate.value,
        original: !mediaSource.TranscodingUrl,
      },
    },
  };
}

/**
 * Asks for a title. One already here, or on its way, only gains a request. One that another account
 * left in line becomes a title of this one, and starts. Never throws: the reason it could not start
 * is in the answer.
 *
 * The files that go with the video are written first. Then the request, what native needs, and the
 * record last, so that a record always has the two others; native only hears of it after that.
 */
export async function requestDownload(
  input: RequestDownloadInput,
  context: DoorContext,
): Promise<RequestOutcome> {
  const { item, mediaSource } = input;
  const itemId = item.Id;
  if (!itemId) return { outcome: "failed", error: new Error("No item id") };
  const pending = starts.get(itemId);
  if (pending && !pending.signal?.aborted) return { outcome: "already" };
  // Of an account that left: this one takes it over, as it does a title left in line.
  if (pending) cancelStarts((other) => other === pending);

  const id = recordId(itemId, mediaSource.Id ?? itemId);
  let videoFileName = mediaFileName(
    itemId,
    mediaSource.Id ?? itemId,
    extensionFor(mediaSource, !!mediaSource.TranscodingUrl),
  );
  let draft: Wanted | undefined;
  let start: Start | undefined;
  let isSaved = false;
  try {
    draft = wantedFrom(input, itemId, videoFileName, context);
    const known = getRecord(id);
    const isLeftByOther = (record: DownloadRecord) =>
      !isFinished(record) && !isOfAccount(record, context);
    if (known && known.state !== "failed" && !isLeftByOther(known)) {
      attachRequest(draft.request, [id]);
      return { outcome: "already" };
    }
    // Native mostly names a title by its item alone, so one version at a time is on its way.
    const others = listRecords().filter(
      (other) =>
        other.itemId === itemId && other.id !== id && !isFinished(other),
    );
    if (
      others.some((other) => other.state !== "failed" && !isLeftByOther(other))
    ) {
      return { outcome: "already" };
    }

    const resumed = resumableFrom(known, mediaSource);
    // An older download is named .mp4 whatever it holds, and native knows its bytes by that name.
    videoFileName =
      resumed?.files.find(({ role }) => role === "media")?.relativePath ??
      videoFileName;
    if (known && !resumed) forgetKeptBytes(known);
    // Also without a record: a video that a cut removal left would be taken for the new one.
    if (!resumed) deleteRecordFiles(known ?? draft.record);

    start = {
      recordId: id,
      requestId: draft.request.id,
      serverUrl: draft.request.serverUrl,
      signal: context.signal,
      cancelled: false,
    };
    starts.set(itemId, start);
    const { updatedMediaSource, ...assets } = await downloadAdditionalAssets({
      item,
      mediaSource,
      videoFileName,
      api: context.api!,
      saveImageFn: input.saveImage,
      saveSeriesImageFn: input.saveSeriesImage,
    });
    const transfer = await newTransfer(
      {
        url: input.url,
        item,
        mediaSource,
        bitrate: input.maxBitrate.value,
        audioStreamIndex: input.audioStreamIndex,
        subtitleStreamIndex: input.subtitleStreamIndex,
      },
      context,
    );
    const { record, request } = wantedFrom(
      { ...input, mediaSource: updatedMediaSource },
      itemId,
      videoFileName,
      context,
      assets,
    );
    draft = { record, request };
    if (start.cancelled) {
      dropStart(start, draft.record);
      return { outcome: "cancelled" };
    }

    const isPaused = isQueuePaused();
    // Signed out meanwhile: the title waits for its account, without its address nor its token.
    const hasLeft = context.signal?.aborted;
    const isNewRequest = !isRequestSaved(request.id);
    try {
      putRequest(request);
      if (!hasLeft) putTransfer(id, transfer);
      putRecord(
        settleNetwork(
          {
            ...(hasLeft ? withoutToken(record) : record),
            state: isPaused ? "paused" : "queued",
            wantedBy: [
              ...new Set([...(known?.wantedBy ?? []), ...record.wantedBy]),
            ],
            resume: resumed && {
              keptBytes: engineResume(resumed).keptBytes,
              reachedBytes: engineResume(resumed).keptBytes,
              tries: 0,
            },
            createdAt: known?.createdAt ?? record.createdAt,
          },
          recordContext(record, context.network),
        ),
      );
    } catch (error) {
      deleteTransfer(id);
      if (isNewRequest) deleteRequest(request.id);
      throw error;
    }
    isSaved = true;
    starts.delete(itemId);
    // Only now: they can be of another account, which would lose them for a title never saved.
    cancelEach(others);
    input.onSaved?.();
    if (hasLeft) return { outcome: "left" };
    return isPaused ? { outcome: "paused" } : await giveToNative(id, context);
  } catch (error) {
    if (start?.cancelled) return { outcome: "cancelled" };
    logAndCaptureError("Failed to start download", error, {
      itemType: item.Type,
    });
    if (start && draft && !isSaved) dropStart(start, draft.record);
    return { outcome: "failed", error };
  } finally {
    if (start && starts.get(itemId) === start) starts.delete(itemId);
  }
}

/** Deletes what a start wrote, unless a record or a newer start of the item has the same files. */
function dropStart(start: Start, record: DownloadRecord): void {
  const newer = starts.get(record.itemId);
  if (getRecord(record.id)) return;
  if (newer && newer !== start && newer.recordId === record.id) return;
  deleteRecordFiles(record);
}

/** Removes a record nothing wants. In this order, so that a removal cut short is found again. */
function dropRecord(record: DownloadRecord): void {
  stopInNative(record);
  deleteRecordFiles(record);
  deleteTransfer(record.id);
  removePendingDownloadOf(record);
  deleteRecord(record.id);
}

/** Drops a request, and every title that nothing else wants: its transfer and its files. */
export function removeDownload(requestId: string): void {
  cancelStarts((start) => start.requestId === requestId);
  const named = listRecords().filter(({ wantedBy }) =>
    wantedBy.includes(requestId),
  );
  try {
    detachRequest(requestId);
  } catch (error) {
    if (isRequestSaved(requestId)) throw error;
    // The request is gone, and a full phone only refused to note it on its titles. They go all the
    // same: that is what makes room.
    writeErrorLog("Could not note a removal on its downloads", error);
  }
  for (const { id } of named) {
    const record = getRecord(id);
    if (record && !isWanted(record)) dropRecord(record);
  }
}

/**
 * Gives up a title that is not finished. Only the requests for this very title go: one that a
 * season or a playlist wants as well stays on its way.
 */
export function cancelDownload(id: string): void {
  cancelStarts((start) => start.recordId === id);
  const record = getRecord(id);
  if (!record || record.state === "done") return;
  for (const requestId of record.wantedBy) {
    if (getRequest(requestId)?.itemId === record.itemId) {
      removeDownload(requestId);
    }
  }
  // Named only by requests that are gone already.
  const left = getRecord(id);
  if (left && !isWanted(left)) dropRecord(left);
}

/** The same by item, which is all a card knows. It also stops one that is still being prepared. */
export function cancelItem(itemId: string): void {
  const start = starts.get(itemId);
  if (start) cancelStarts((other) => other === start);
  for (const record of listRecords()) {
    // A finished one whose file is gone reads as failed, and stays in the list.
    if (record.itemId === itemId && !isFinished(record)) {
      cancelDownload(record.id);
    }
  }
}

/**
 * Gives up several. One the storage refuses does not keep the others.
 *
 * @returns how many it refused.
 */
export function cancelEach(records: DownloadRecord[]): number {
  let failed = 0;
  for (const { id } of records) {
    try {
      cancelDownload(id);
    } catch (error) {
      failed++;
      writeErrorLog("Could not remove a download with others", error);
    }
  }
  return failed;
}

/**
 * Gives up the titles that failed or are paused, with the bytes they kept: no screen lists them,
 * so they go with the finished ones.
 *
 * @returns how many the storage refused to remove.
 */
export function cancelStopped(
  isConcerned: (record: DownloadRecord) => boolean = () => true,
): number {
  const isStopped = ({ state }: DownloadRecord) =>
    state === "failed" || state === "paused";
  return cancelEach(
    listRecords().filter(
      (record) =>
        isStopped(record) && !isFinished(record) && isConcerned(record),
    ),
  );
}

/** Finishes the removals the app was closed in the middle of. */
export function finishRemovals(): void {
  for (const record of listUnwantedRecords()) {
    try {
      dropRecord(record);
    } catch (error) {
      writeErrorLog("Could not finish removing a download", error);
    }
  }
}

let lastTurn: Promise<void> = Promise.resolve();

/** One at a time: a resume that overtook its pause would leave titles paused for good. */
function inTurn(work: () => Promise<void>): Promise<void> {
  const turn = lastTurn.then(work);
  lastTurn = turn.catch(() => {});
  return turn;
}

/** Stops the whole queue and keeps the bytes of every original. */
export function pauseDownloads(): Promise<void> {
  return inTurn(async () => {
    storage.set(DOWNLOAD_QUEUE_PAUSED_KEY, true);
    for (const { id } of queueFromItsEnd()) {
      try {
        await pauseInNative(id);
      } catch (error) {
        writeErrorLog("Could not note a paused download", error);
      }
    }
  });
}

/** Gives the paused titles back to native, in the order they were asked for. */
export function resumeDownloads(context: DoorContext): Promise<void> {
  return inTurn(async () => {
    storage.remove(DOWNLOAD_QUEUE_PAUSED_KEY);
    for (const { id } of listRecords()) {
      const record = getRecord(id);
      if (record?.state !== "paused") continue;
      try {
        putRecord(
          nextRecord(
            record,
            { type: "resumed" },
            recordContext(record, context.network),
          ),
        );
        await giveToNative(id, context);
      } catch (error) {
        writeErrorLog("Could not resume a download", error);
      }
    }
  });
}

/**
 * Puts a failed title back in line, from the bytes it kept. Its address went with the failure, so
 * a new one is asked for.
 *
 * @returns false when there is nothing to try again, as for a file the server no longer has.
 */
export async function retryDownload(
  id: string,
  context: DoorContext,
): Promise<boolean> {
  const record = getRecord(id);
  if (!record || !canRetry(record)) return false;
  const engineContext = recordContext(record, context.network);
  const queued = nextRecord(record, { type: "retried" }, engineContext);
  if (isQueuePaused()) {
    putRecord(
      nextRecord(queued, { type: "paused", keptBytes: 0 }, engineContext),
    );
    return true;
  }
  putRecord(queued);
  await giveToNative(id, context);
  return true;
}
