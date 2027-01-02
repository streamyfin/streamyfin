import { isAxiosError } from "axios";
import { Platform } from "react-native";
import BackgroundDownloader, {
  type ActiveDownload,
} from "@/modules/background-downloader";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { cancelTransfer } from "../cancelledTransfers";
import { engineResume } from "../engine/resume";
import { canRetry, failureCode, nextRecord } from "../engine/transitions";
import type { NetworkAccess, TransferFailure } from "../engine/types";
import { deleteRecordFiles, deleteUnclaimedVideo } from "../fileOperations";
import { getRecord, listRecords, putRecord } from "../store/store";
import type { DownloadRecord } from "../store/types";
import {
  isLinkOfAnother,
  resolveTransferUrl,
  transferHeaders,
  withoutToken,
} from "./address";
import {
  type DoorContext,
  isOfAccount,
  recordContext,
  requestsOf,
} from "./context";
import {
  destinationPathOf,
  type HandOverOptions,
  handOver,
  isTranscoded,
} from "./handOver";
import { newTransfer } from "./newTransfer";
import {
  deleteTransfer,
  getTransfer,
  putTransfer,
  startRenewal,
  type Transfer,
} from "./transferStore";

export type HandOverOutcome =
  { outcome: "started" | "cancelled" } | { outcome: "failed"; error: unknown };

/** Whether native has the record, or should: neither paused nor over. */
export const isInQueue = ({ state }: DownloadRecord): boolean =>
  state === "queued" || state === "running" || state === "waiting";

/** Drops the bytes of a title no native queue holds. Android's are files, deleted with the rest. */
export function forgetKeptBytes(record: DownloadRecord): void {
  try {
    BackgroundDownloader.forgetPausedDownload(destinationPathOf(record));
  } catch (error) {
    writeErrorLog("Could not forget what a download had kept", error);
  }
}

function cancelInNative(url: string, taskId: number | undefined): void {
  if (taskId === undefined) BackgroundDownloader.cancelQueuedDownload(url);
  else cancelTransfer(taskId);
}

/** Stops the transfer of a record that is given up, and drops what it had kept. */
export function stopInNative(record: DownloadRecord): void {
  if (record.state === "done") return;
  const transfer = isInQueue(record) ? getTransfer(record.id) : undefined;
  if (transfer) cancelInNative(transfer.url, transfer.taskId);
  else forgetKeptBytes(record);
}

/**
 * Notes a failure native does not try again, and drops the address: whatever comes next asks for
 * another. Failed, but for a first refusal, which puts the record back in line to be given to
 * native with that new address.
 *
 * @param isFinal False to put the record back in line as well while the engine allows it a new try.
 */
export function noteFailure(
  record: DownloadRecord,
  failure: TransferFailure,
  network: NetworkAccess,
  keptBytes = engineResume(record).keptBytes,
  isFinal = true,
): DownloadRecord {
  const context = recordContext(record, network);
  // Only a running record can fail, and this one may have failed before its start was heard.
  const running = nextRecord(record, { type: "started" }, context);
  const settled = nextRecord(
    running,
    { type: "failed", failure, keptBytes },
    context,
  );
  let next = settled;
  // The same object is a record the failure is not for: one paused meanwhile stays paused.
  const goesOn =
    settled !== record &&
    settled.state !== "failed" &&
    !engineResume(settled).freshAddress;
  if (goesOn) {
    next = {
      // The engine would wait for native to start it, but native is done with it.
      ...settled,
      state: isFinal ? "failed" : "queued",
      waitReason: undefined,
      lastError: { code: failureCode(failure), at: context.now },
      resume: { ...engineResume(settled), retryAt: undefined },
    };
  }
  // The server no longer has the file, so nothing can complete what is here of it.
  const isLost = next.state === "failed" && !canRetry(next);
  const noted = isLost ? { ...next, resume: undefined } : next;
  putRecord(noted);
  deleteTransfer(record.id);
  if (isLost) {
    forgetKeptBytes(noted);
    deleteRecordFiles(noted);
  }
  return noted;
}

/** Native took the title and started it at once. Its event says so too, but later. */
function noteRunning(record: DownloadRecord, network: NetworkAccess): void {
  const next = nextRecord(
    record,
    { type: "started" },
    recordContext(record, network),
  );
  if (next === record) return;
  try {
    putRecord(next);
  } catch (error) {
    writeErrorLog("Could not note that a download started", error);
  }
}

/** The record as the server would send it now: an original and a conversion share no byte or try. */
function sentAs(record: DownloadRecord, transcodingUrl: string | undefined) {
  if (!record.media) return record;
  const next: DownloadRecord = {
    ...record,
    media: {
      ...record.media,
      mediaSource: {
        ...record.media.mediaSource,
        TranscodingUrl: transcodingUrl,
      },
      userData: { ...record.media.userData, isTranscoded: !!transcodingUrl },
    },
  };
  return isTranscoded(next) === isTranscoded(record)
    ? next
    : { ...next, attempts: 0, resume: undefined };
}

/** Builds the address of a record that has none. Undefined when it is no longer the one to use. */
async function renewTransfer(
  id: string,
  context: DoorContext,
  isLatest: () => boolean,
): Promise<Transfer | undefined> {
  const before = getRecord(id);
  if (!before?.media) throw new Error("Nothing says what to download");
  const [request] = requestsOf(before);
  const { url, mediaSource } = await resolveTransferUrl(
    before,
    request,
    context,
  );
  const transfer = await newTransfer(
    {
      url,
      item: before.media.item,
      mediaSource,
      bitrate: request?.quality?.bitrate,
      audioStreamIndex: before.media.userData?.audioStreamIndex,
      subtitleStreamIndex: before.media.userData?.subtitleStreamIndex,
    },
    context,
  );
  const record = getRecord(id);
  // Cancelled, or its account has left and the address is of no use to the next one.
  if (!record || context.signal?.aborted) return undefined;
  // With two addresses, each hand over would stop the transfer of the other.
  if (!isLatest()) return undefined;
  const next = sentAs(record, mediaSource.TranscodingUrl ?? undefined);
  if (isTranscoded(next) !== isTranscoded(record)) forgetKeptBytes(record);
  putTransfer(id, transfer);
  putRecord(next);
  return transfer;
}

/**
 * Gives a record to native, with a new address when it has none. What happened to it while the
 * server or native was answering wins: a cancel or a pause finds nothing to stop until then.
 *
 * One whose address or headers cannot be made now stays in line, for the next opening of the app.
 * So does one of another account, until that one is back.
 */
export async function giveToNative(
  id: string,
  context: DoorContext,
  options?: HandOverOptions,
): Promise<HandOverOutcome> {
  const asked = getRecord(id);
  if (asked && !isOfAccount(asked, context)) return { outcome: "started" };
  let transfer: Transfer | undefined;
  let headers: Record<string, string> | undefined;
  let isLatest = () => true;
  try {
    const known = getTransfer(id);
    if (known && isLinkOfAnother(known.url, context)) deleteTransfer(id);
    transfer = getTransfer(id);
    if (!transfer) {
      isLatest = startRenewal(id);
      transfer = await renewTransfer(id, context, isLatest);
    }
    headers = transfer && transferHeaders(transfer.url, context.api);
  } catch (error) {
    writeErrorLog("A download waits for its address", error);
    const record = getRecord(id);
    if (!record) return { outcome: "cancelled" };
    // Asked for again since: the title is up to that request, even while it still waits.
    if (!isLatest()) return { outcome: "started" };
    // Its account has left: the refusal is not about the title, which waits for its return.
    if (context.signal?.aborted) return { outcome: "started" };
    const status = isAxiosError(error) ? error.response?.status : undefined;
    // Not a 401: that is the session, and the title goes on once signed in again.
    if (status === 403 || status === 404) {
      const { state } = noteFailure(
        record,
        { kind: "http", status },
        context.network,
      );
      // A first refusal leaves it in line, for a new address at the next opening.
      if (state === "failed") return { outcome: "failed", error };
    }
    return { outcome: "started" };
  }

  const record = getRecord(id);
  if (!record) return { outcome: "cancelled" };
  // Paused while its address was being built, or up to a later request for one.
  if (!transfer || !isInQueue(record)) return { outcome: "started" };

  let taskId: number;
  try {
    taskId = await handOver(record, transfer, headers, options);
  } catch (error) {
    logAndCaptureError("Native refused a download", error, {
      itemType: record.media?.item.Type,
    });
    const current = getRecord(id);
    if (!current || getTransfer(id)?.url !== transfer.url) {
      return { outcome: "cancelled" };
    }
    noteFailure(current, { kind: "other" }, context.network);
    return { outcome: "failed", error };
  }

  const current = getRecord(id);
  if (current?.state === "paused") {
    await pauseInNative(id);
  } else if (
    !current ||
    (isInQueue(current) && getTransfer(id)?.url !== transfer.url)
  ) {
    cancelInNative(transfer.url, taskId === -1 ? undefined : taskId);
    return { outcome: "cancelled" };
  } else if (taskId !== -1 && !options?.isInNative) {
    // One native had already can have a task and still wait for its next try.
    noteRunning(current, context.network);
  }
  return { outcome: "started" };
}

/**
 * Takes a record out of the native queue, by its file: one still in line has no task. Its bytes
 * stay on the device and its address in the store. When native fails, it goes on as it was.
 */
export async function pauseInNative(id: string): Promise<void> {
  const before = getRecord(id);
  if (!before) return;
  let keptBytes: number | null;
  try {
    keptBytes = await BackgroundDownloader.pauseDownloadTo(
      destinationPathOf(before),
    );
  } catch (error) {
    writeErrorLog("Could not pause a download", error);
    return;
  }

  const record = getRecord(id);
  if (!record) {
    // Cancelled while native was stopping it, and so keeping its bytes.
    forgetKeptBytes(before);
    deleteRecordFiles(before);
    return;
  }
  // Finished, or failed, before native could stop it.
  if (!isInQueue(record) && record.state !== "paused") return;

  // Null is a title native does not have: what the record knew is all there is to go by.
  const bytes = isTranscoded(record)
    ? 0
    : (keptBytes ?? engineResume(record).keptBytes);
  const paused = nextRecord(
    record,
    { type: "paused", keptBytes: bytes },
    recordContext(record, "unmetered"),
  );
  const resume = engineResume(paused);
  // The engine only takes bytes from a running record. One between two tries has some too.
  putRecord({
    ...paused,
    resume: {
      ...resume,
      keptBytes: bytes,
      reachedBytes: Math.max(resume.reachedBytes, bytes),
    },
  });
  const transfer = getTransfer(id);
  if (transfer?.taskId !== undefined) {
    putTransfer(id, { ...transfer, taskId: undefined });
  }
}

/** The titles in the queue, for who takes them all out: from the last to the first, and the running
 * one at the end, as native starts the next title as soon as that one leaves. */
export function queueFromItsEnd(): DownloadRecord[] {
  const queue = listRecords().filter(isInQueue);
  const isRunning = ({ state }: DownloadRecord) => state === "running";
  return [
    ...queue.filter((record) => !isRunning(record)).reverse(),
    ...queue.filter(isRunning),
  ];
}

/**
 * Takes a title out of native until its account is back, with everything that says where it comes
 * from. It stays in line, or paused, or failed. Android keeps its bytes. On iOS they go: they hold
 * the request as it was sent, with the token and the proxy's headers.
 */
export async function leaveNative(id: string): Promise<void> {
  deleteTransfer(id);
  const saved = getRecord(id);
  if (!saved) return;
  const before = withoutToken(saved);
  if (before !== saved) putRecord(before);
  if (isInQueue(before)) await pauseInNative(id);
  const record = getRecord(id);
  if (!record || record.state === "done") return;
  const isIos = Platform.OS === "ios";
  if (isIos) forgetKeptBytes(record);
  const context = recordContext(record, "unmetered");
  const { keptBytes, cutAt } = engineResume(record);
  // Paused first, for one native failed to pause. Both leave a failed one as it is.
  const next = isInQueue(before)
    ? nextRecord(
        nextRecord(record, { type: "paused", keptBytes }, context),
        { type: "resumed" },
        context,
      )
    : record;
  if (isIos) {
    // The network can still turn out to have gone with the cut, which gives its try back.
    const resume = cutAt === undefined ? undefined : { cutAt };
    putRecord({ ...next, resume });
  } else if (next !== record) {
    putRecord(next);
  }
}

/** Stops a transfer no record accounts for: its title was given up while native was away. */
export async function stopUnwanted({
  taskId,
  url,
  destinationPath,
}: ActiveDownload): Promise<void> {
  if (taskId !== -1) {
    cancelTransfer(taskId);
  } else if (destinationPath) {
    // Not by its address, which a title that is wanted can share and Android can fail to read.
    await BackgroundDownloader.pauseDownloadTo(destinationPath);
    BackgroundDownloader.forgetPausedDownload(destinationPath);
    deleteUnclaimedVideo(destinationPath);
  } else {
    BackgroundDownloader.cancelQueuedDownload(url);
  }
}
