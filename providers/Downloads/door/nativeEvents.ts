import { DOWNLOAD_PENDING_CARRIED_KEY } from "@/constants/Downloads";
import type {
  DownloadErrorEvent,
  DownloadRetryingEvent,
  DownloadStartedEvent,
} from "@/modules/background-downloader";
import { writeErrorLog, writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { cancelTransfer, isCancelledTransfer } from "../cancelledTransfers";
import { engineResume } from "../engine/resume";
import { failureCode, nextRecord } from "../engine/transitions";
import { getPendingDownload } from "../pendingDownloads";
import { isFinished } from "../store/downloadedItem";
import { getRecord, listRecords, putRecord } from "../store/store";
import type { DownloadRecord } from "../store/types";
import { type DoorContext, recordContext } from "./context";
import { giveToNative, isInQueue, noteFailure } from "./nativeQueue";
import { getTransfer, putTransfer } from "./transferStore";

/** The record of the title native names, of which one version at a time is on its way. */
const recordOnItsWay = (itemId: string): DownloadRecord | undefined =>
  listRecords().find(
    (record) => record.itemId === itemId && !isFinished(record),
  );

/**
 * The record an event is about. None for a transfer that was cancelled or replaced since: what it
 * reports is not about the one the record waits for. Nor for one paused or over.
 */
function recordOf({
  itemId,
  taskId,
}: {
  itemId?: string;
  taskId: number;
}): DownloadRecord | undefined {
  // Without an item id it is not ours: the music downloads follow their own tasks.
  if (!itemId || isCancelledTransfer(taskId)) return undefined;
  const record = recordOnItsWay(itemId);
  if (!record || !isInQueue(record)) return undefined;
  const known = getTransfer(record.id)?.taskId;
  // Native reports -1 for a title that has no task yet.
  const isOther = known !== undefined && taskId !== -1 && known !== taskId;
  return isOther ? undefined : record;
}

/**
 * Runs what writes to the store. When the storage refuses, the record stays as it was and the next
 * opening of the app compares it with native again.
 */
function saved<T>(write: () => T): T | undefined {
  try {
    return write();
  } catch (error) {
    writeErrorLog("Could not note what happened to a download", error);
    return undefined;
  }
}

/** Whether the previous version of the app asked for it, and the store does not have it yet. */
const isLeftToCarryOver = (itemId: string): boolean =>
  !storage.getBoolean(DOWNLOAD_PENDING_CARRIED_KEY) &&
  getPendingDownload(itemId) !== undefined;

/** The transfer runs, for the first time or after a wait. Its task can be a new one. */
export function applyStarted(
  { itemId, taskId }: DownloadStartedEvent,
  { network }: DoorContext,
): DownloadRecord | undefined {
  if (!itemId || isCancelledTransfer(taskId)) return undefined;
  const record = recordOnItsWay(itemId);
  if (!record) {
    // The record is saved before native gets the title, so this one was cancelled while native was
    // starting it: the cancel only had the queue to look in, and it was no longer there.
    if (!isLeftToCarryOver(itemId)) cancelTransfer(taskId);
    return undefined;
  }
  if (!isInQueue(record)) return undefined;
  return saved(() => {
    const transfer = getTransfer(record.id);
    if (transfer && transfer.taskId !== taskId) {
      putTransfer(record.id, { ...transfer, taskId });
    }
    const next = nextRecord(
      record,
      { type: "started" },
      recordContext(record, network),
    );
    if (next !== record) putRecord(next);
    return next;
  });
}

/**
 * The transfer stopped and native starts it again by itself, so this never shows a failure: where
 * the engine's own rules would give up, the title waits for its server.
 */
export function applyRetrying(
  event: DownloadRetryingEvent,
  { network }: DoorContext,
): DownloadRecord | undefined {
  const record = recordOf(event);
  if (!record) return undefined;
  const { failure, keptBytes, retryAt } = event;
  const context = recordContext(record, network);
  const running = nextRecord(record, { type: "started" }, context);
  const settled = nextRecord(
    running,
    { type: "failed", failure, keptBytes },
    context,
  );
  const givesUp =
    settled.state === "failed" || !!engineResume(settled).freshAddress;
  if (givesUp) {
    writeToLog("WARN", "Native tries a download the engine would give up", {
      failure: failureCode(failure),
      attempts: settled.attempts,
    });
  }
  const next: DownloadRecord = {
    ...settled,
    ...(givesUp && { state: "waiting", waitReason: "server" }),
    // Native's own time: the engine's is a guess at it. Refused here, it was given no new address.
    resume: { ...engineResume(settled), retryAt, freshAddress: undefined },
  };
  return saved(() => {
    putRecord(next);
    return next;
  });
}

/**
 * Native gave the title up. That is a failure to show, but for the first refusal by the server:
 * the token or the proxy's headers may have changed, so the title is handed over once more with a
 * new address.
 */
export async function applyError(
  event: DownloadErrorEvent,
  context: DoorContext,
): Promise<DownloadRecord | undefined> {
  const record = recordOf(event);
  if (!record) return undefined;
  const { failure = { kind: "other" }, keptBytes } = event;
  const next = saved(() =>
    noteFailure(record, failure, context.network, keptBytes),
  );
  if (!next || next.state === "failed") return next;
  try {
    await giveToNative(record.id, context);
  } catch (error) {
    writeErrorLog("Could not hand over a download that was refused", error);
  }
  return getRecord(record.id);
}
