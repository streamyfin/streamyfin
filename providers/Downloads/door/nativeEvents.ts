import { File } from "expo-file-system";
import type {
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadProgressEvent,
  DownloadRetryingEvent,
  DownloadStartedEvent,
} from "@/modules/background-downloader";
import { writeErrorLog, writeToLog } from "@/utils/log";
import { cancelTransfer, isCancelledTransfer } from "../cancelledTransfers";
import { engineResume } from "../engine/resume";
import { failureCode, nextRecord, settleNetwork } from "../engine/transitions";
import type { NetworkAccess } from "../engine/types";
import { deleteUnclaimedVideo } from "../fileOperations";
import { isFinished } from "../store/downloadedItem";
import { getRecord, listRecords, putRecord } from "../store/store";
import type { DownloadRecord } from "../store/types";
import { filePathToUri } from "../utils";
import { isLeftToCarryOver } from "./carryPending";
import { type DoorContext, isOfAccount, recordContext } from "./context";
import { isQueuePaused } from "./door";
import { finishTransfer } from "./finishTransfer";
import { destinationPathOf, isTransferOf } from "./handOver";
import {
  giveToNative,
  isInQueue,
  leaveNative,
  noteFailure,
  pauseInNative,
} from "./nativeQueue";
import { getTransfer, putTransfer } from "./transferStore";

/** The record of the title native names, of which one version at a time is on its way. */
const recordOnItsWay = (itemId: string): DownloadRecord | undefined =>
  listRecords().find(
    (record) => record.itemId === itemId && !isFinished(record),
  );

/**
 * The record an event is about. None for a transfer that was cancelled or replaced since: what it
 * reports is not about the one the record waits for.
 */
function unfinishedRecordOf({
  itemId,
  taskId,
}: {
  itemId?: string;
  taskId: number;
}): DownloadRecord | undefined {
  // Without an item id it is not ours: the music downloads follow their own tasks.
  if (!itemId || isCancelledTransfer(taskId)) return undefined;
  const record = recordOnItsWay(itemId);
  if (!record) return undefined;
  const known = getTransfer(record.id)?.taskId;
  // Native reports -1 for a title that has no task yet.
  const isOther = known !== undefined && taskId !== -1 && known !== taskId;
  return isOther ? undefined : record;
}

/** The same, but none for a record paused or over: nothing about its transfer matters then. */
function recordOf(event: {
  itemId?: string;
  taskId: number;
}): DownloadRecord | undefined {
  const record = unfinishedRecordOf(event);
  return record && isInQueue(record) ? record : undefined;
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
 * Notes whether the response says how long it is, which is how a file cut short is told once it
 * ends. False while the transfer is not known to be the one the record waits for.
 */
export function applyLength({
  itemId,
  taskId,
  totalBytes,
}: DownloadProgressEvent): boolean {
  const record = recordOf({ itemId, taskId });
  const transfer = record && getTransfer(record.id);
  if (!record || transfer?.taskId !== taskId) return false;
  const hasContentLength = totalBytes > 0 && Number.isFinite(totalBytes);
  if (transfer.hasContentLength !== hasContentLength) {
    saved(() => putTransfer(record.id, { ...transfer, hasContentLength }));
  }
  return true;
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
  // A cut without a next try is Android stopping the transfer by itself, or waiting to know whether
  // the network went. It uses no try there, and must not here.
  const isStop = failure.kind === "cut" && retryAt === undefined;
  const settled = nextRecord(
    running,
    isStop
      ? { type: "interrupted", keptBytes }
      : { type: "failed", failure, keptBytes },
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
 * Gives back the try a cut has cost when the network turns out to have gone with it, also once the
 * next one runs: iOS leaves it to wait. Only that, native says where the title is.
 *
 * @param heardAt when the system said so, which can be a while before it is applied.
 */
export function applyNetwork(
  network: NetworkAccess,
  heardAt = Date.now(),
): void {
  for (const record of listRecords()) {
    if (!isInQueue(record) && record.state !== "paused") continue;
    const { attempts, resume } = settleNetwork(
      record.state === "running" ? { ...record, state: "queued" } : record,
      { ...recordContext(record, network), now: heardAt },
    );
    if (attempts >= record.attempts) continue;
    saved(() => putRecord({ ...record, attempts, resume }));
  }
}

/** Gives native a title that is back in line after it ended there. One that is over stays so. */
async function handOverAgain(
  record: DownloadRecord,
  context: DoorContext,
  onBackInLine?: () => void,
): Promise<DownloadRecord | undefined> {
  if (!isInQueue(record)) return record;
  onBackInLine?.();
  try {
    // The pause may not have got to this one yet.
    if (isQueuePaused()) await pauseInNative(record.id);
    else await giveToNative(record.id, context);
  } catch (error) {
    writeErrorLog("Could not hand over a download again", error);
  }
  const current = getRecord(record.id);
  // Cancelled and asked for again meanwhile: that download tells its own end.
  return current?.createdAt === record.createdAt ? current : undefined;
}

/**
 * Native gave the title up. That is a failure to show, but for the first refusal by the server:
 * the token or the proxy's headers may have changed, so the title is handed over once more with a
 * new address. Nor is it one for a title whose account has left: that is why it was refused.
 *
 * @param onBackInLine runs once the record says so, before the server is asked for that address.
 */
export async function applyError(
  event: DownloadErrorEvent,
  context: DoorContext,
  onBackInLine?: () => void,
): Promise<DownloadRecord | undefined> {
  const record = recordOf(event);
  if (!record) return undefined;
  if (!isOfAccount(record, context)) {
    await leaveNative(record.id);
    return getRecord(record.id);
  }
  const { failure = { kind: "other" }, keptBytes } = event;
  const next = saved(() =>
    noteFailure(record, failure, context.network, keptBytes),
  );
  return next && handOverAgain(next, context, onBackInLine);
}

/**
 * Native put the whole video in place. That also finishes a title paused as its last bytes came in.
 * A video no record waits for was cancelled while it ended, and is deleted.
 *
 * A conversion that ended short is handed over once more, as another conversion.
 *
 * @param onBackInLine runs once the record says so, before the server is asked for its address.
 */
export async function applyCompleted(
  event: DownloadCompleteEvent,
  context: DoorContext,
  onBackInLine?: () => void,
): Promise<DownloadRecord | undefined> {
  // A music download, which follows its own tasks.
  if (!event.itemId) return undefined;
  const record = unfinishedRecordOf(event);
  if (!record || !isTransferOf(record, event.filePath)) {
    deleteUnclaimedVideo(event.filePath);
    return undefined;
  }
  // Under its own path: the one native tells can be of a container iOS has moved since.
  const next = finishTransfer(
    record,
    new File(filePathToUri(destinationPathOf(record))),
  );
  return next && handOverAgain(next, context, onBackInLine);
}
