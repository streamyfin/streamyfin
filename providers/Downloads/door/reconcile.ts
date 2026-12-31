import { Platform } from "react-native";
import BackgroundDownloader, {
  type ActiveDownload,
  type FailedDownload,
} from "@/modules/background-downloader";
import { getHeadersForUrl } from "@/utils/customHeaders";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { missingNetwork } from "../engine/lanes";
import { failureRule } from "../engine/retryPolicy";
import { nextRecord } from "../engine/transitions";
import { getRecord, listRecords, putRecord } from "../store/store";
import type { DownloadRecord } from "../store/types";
import { isLinkOfAnother } from "./address";
import { isLeftToCarryOver } from "./carryPending";
import { type DoorContext, isOfAccount, recordContext } from "./context";
import { finishRemovals, isQueuePaused } from "./door";
import { finishTransfer } from "./finishTransfer";
import { isTransferOf, videoOf } from "./handOver";
import {
  giveToNative,
  isInQueue,
  leaveNative,
  noteFailure,
  pauseInNative,
  stopUnwanted,
} from "./nativeQueue";
import { deleteTransfer, getTransfer, putTransfer } from "./transferStore";

/** What a comparison settled, for the caller to tell the user. */
export interface Settled {
  finished: DownloadRecord[];
  failed: DownloadRecord[];
}

/** What is left to do in native once every record says where it is. */
interface Remaining {
  leave: string[];
  pause: string[];
  give: { id: string; isInNative: boolean }[];
}

/**
 * The item id alone does not tell: one version of an item can be cancelled and another started
 * before native has let go of the first.
 */
function isAbout(
  record: DownloadRecord,
  {
    itemId,
    destinationPath,
  }: Pick<ActiveDownload, "itemId" | "destinationPath">,
): boolean {
  if (itemId !== record.itemId) return false;
  if (!destinationPath) return true;
  try {
    return isTransferOf(record, destinationPath);
  } catch {
    // No safe file name: native never got it.
    return false;
  }
}

/** Runs a step of one title. What the storage or native refuses is tried at the next opening. */
async function attempt(step: () => unknown): Promise<void> {
  try {
    await step();
  } catch (error) {
    writeErrorLog("Could not settle a download", error);
  }
}

/** Notes the task native has a title under, for a cancel to stop it. A new process knows none. */
function noteTask(record: DownloadRecord, taskId = -1): void {
  const transfer = getTransfer(record.id);
  const known = taskId === -1 ? undefined : taskId;
  if (!transfer || transfer.taskId === known) return;
  putTransfer(record.id, { ...transfer, taskId: known });
}

/** The record as native has the title. The same object when it already said so. */
function asInNative(
  record: DownloadRecord,
  state: NonNullable<ActiveDownload["state"]>,
  { network }: DoorContext,
): DownloadRecord {
  const context = recordContext(record, network);
  if (state === "running")
    return nextRecord(record, { type: "started" }, context);
  // Native does not say what a title waits for.
  const lasting = record.waitReason === "space" ? "space" : "server";
  const waitReason =
    missingNetwork(context.requests, network) ??
    (state === "waiting" ? lasting : undefined);
  const next = waitReason ? "waiting" : "queued";
  if (record.state === next && record.waitReason === waitReason) return record;
  return {
    ...record,
    state: next,
    waitReason,
    resume: record.resume && { ...record.resume, retryAt: undefined },
    updatedAt: context.now,
  };
}

/** Whether native has the title but cannot start it with what it knows. */
function lacksRequest(
  { id }: DownloadRecord,
  { url, state }: ActiveDownload,
  { api }: DoorContext,
): boolean {
  const transfer = getTransfer(id);
  // Android gives no address when its keystore no longer opens what it saved.
  if (!transfer || !url) return true;
  // iOS never writes the proxy's headers to the disk, so a title in line waits for the app to say
  // them again. It makes Authorization by itself.
  return (
    Platform.OS === "ios" &&
    state === "queued" &&
    !!getHeadersForUrl(transfer.url, { jellyfinBaseUrl: api?.basePath })
  );
}

/** Puts one record in the state it really is in. Synchronous: nothing changes under it. */
function settle(
  record: DownloadRecord,
  native: ActiveDownload | undefined,
  failure: FailedDownload | undefined,
  context: DoorContext,
  settled: Settled,
  remaining: Remaining,
): void {
  const { id, lastError } = record;
  const isPaused = record.state === "paused";
  if (!isInQueue(record) && !isPaused) {
    // Left there when the app was closed right after the record was saved: it holds the token.
    deleteTransfer(id);
    return;
  }
  const isOurs = isOfAccount(record, context);

  // Its event may have been heard already, and the title be on its way to its next try.
  const isNews = failure && !(lastError && lastError.at >= failure.failedAt);
  if (isOurs && isNews && !isPaused) {
    const next = noteFailure(
      record,
      failure.failure,
      context.network,
      failure.keptBytes,
    );
    if (next.state === "failed") settled.failed.push(next);
    // The app was closed before the pause got to this one.
    else if (isQueuePaused()) remaining.pause.push(id);
    else remaining.give.push({ id, isInNative: false });
    return;
  }
  // Refused as the user paused it: it resumes with a new address, not the refused one.
  if (isNews && failureRule(failure.failure) === "refresh") deleteTransfer(id);

  const video = native ? undefined : videoOf(record);
  if (video) {
    const next = finishTransfer(record, video);
    if (next?.state === "done") settled.finished.push(next);
    if (next?.state === "failed") settled.failed.push(next);
    if (!isOurs) {
      // Cut short, it still has the token of the account that left.
      if (next && next.state !== "done") remaining.leave.push(id);
      return;
    }
    // A conversion that ended short, and has its new try.
    if (next?.state === "queued") {
      if (isQueuePaused()) remaining.pause.push(id);
      else remaining.give.push({ id, isInNative: false });
    }
    return;
  }

  if (!isOurs) {
    // Left there by a sign-out cut short, or by a version that let it go on.
    const isStillThere =
      native || getTransfer(id) || record.state === "running";
    if (isStillThere) remaining.leave.push(id);
    return;
  }

  if (isPaused || isQueuePaused()) {
    // Else the app was closed before the pause got to this one.
    if (native || !isPaused) remaining.pause.push(id);
    return;
  }

  const link = getTransfer(id)?.url;
  if (native && link && isLinkOfAnother(link, context)) {
    // Started for the account before this one: out first, then in line again with a new address.
    remaining.leave.push(id);
    remaining.give.push({ id, isInNative: false });
    return;
  }

  const state = native ? (native.state ?? "running") : "queued";
  const next = asInNative(record, state, context);
  if (next !== record) putRecord(next);
  if (!native || lacksRequest(record, native, context)) {
    remaining.give.push({ id, isInNative: !!native });
  }
}

// Music downloads have no item id, and follow their own tasks.
const isUnwanted = (transfer: ActiveDownload): boolean =>
  !!transfer.itemId &&
  !listRecords().some((record) => isAbout(record, transfer)) &&
  !isLeftToCarryOver(transfer.itemId);

let isReading = false;
let heardMeanwhile: (() => void)[] = [];

/**
 * Runs what changes the records, after the comparison under way if there is one: it passes over
 * those that change meanwhile.
 */
export function onceCompared(change: () => void): void {
  if (isReading) heardMeanwhile.push(change);
  else change();
}

/** All of it in order: a network that went and came back has gone all the same. */
function applyHeard(): void {
  const changes = heardMeanwhile;
  heardMeanwhile = [];
  for (const change of changes) change();
}

function endReading(): void {
  isReading = false;
  applyHeard();
}

async function compareWithNative(
  context: DoorContext,
  onCompared?: (settled: Settled) => void,
): Promise<Settled | undefined> {
  isReading = true;
  const before = listRecords();
  let active: ActiveDownload[];
  let failures: FailedDownload[];
  try {
    active = await BackgroundDownloader.getActiveDownloads();
    // Second: native gives each failure once, and without the list none could be settled.
    failures = await BackgroundDownloader.takeFailedDownloads();
  } catch (error) {
    // Every title would look lost.
    logAndCaptureError("Querying native downloads failed", error);
    return undefined;
  }

  // One that changed since was heard of in another way, which is newer than these lists.
  const isUnchanged = (record: DownloadRecord) =>
    getRecord(record.id) === record;
  // Native lists what runs before what is queued. When both are there for one file, the queued
  // transfer is the newer start.
  const inNative = (record: DownloadRecord) =>
    active.findLast((transfer) => isAbout(record, transfer));

  for (const record of before.filter(isUnchanged)) {
    await attempt(() => noteTask(record, inNative(record)?.taskId));
  }
  const unwanted = active.filter(isUnwanted);
  finishRemovals();

  const toSettle = before.filter(isUnchanged).map(({ id }) => id);
  // First: a conversion found cut short needs the try a network loss gives back.
  applyHeard();
  const records = toSettle.flatMap((id) => getRecord(id) ?? []);

  let settled: Settled = { finished: [], failed: [] };
  const remaining: Remaining = { leave: [], pause: [], give: [] };
  for (const record of records) {
    if (!isUnchanged(record)) continue;
    await attempt(() =>
      settle(
        record,
        inNative(record),
        failures.findLast((failure) => isAbout(record, failure)),
        context,
        settled,
        remaining,
      ),
    );
  }

  // Before the titles are handed over, with the tries they have left.
  endReading();

  for (const transfer of unwanted) {
    await attempt(() => isUnwanted(transfer) && stopUnwanted(transfer));
  }
  for (const id of remaining.leave.reverse()) {
    await attempt(() => leaveNative(id));
  }
  // From the last to the first, as the whole queue is paused.
  for (const id of remaining.pause.reverse()) {
    await attempt(() => pauseInNative(id));
  }
  if (onCompared && remaining.give.length > 0) {
    const compared = settled;
    settled = { finished: [], failed: [] };
    await attempt(() => onCompared(compared));
  }
  for (const { id, isInNative } of remaining.give) {
    await attempt(async () => {
      const record = getRecord(id);
      if (!record || !isInQueue(record)) return;
      const { outcome } = await giveToNative(id, context, { isInNative });
      const next = getRecord(id);
      if (outcome === "failed" && next) settled.failed.push(next);
    });
  }
  return settled;
}

let comparison: Promise<Settled | undefined> | undefined;

/**
 * Compares the store with native: the store says what is wanted and what is over, native where
 * each transfer is. At launch and each time the app comes back to the front, since the events of a
 * time without the app were told to nobody.
 *
 * One at a time. Undefined when native could not be asked: nothing was settled.
 *
 * @param onCompared gets what is settled so far before the titles native lacks are handed over, when
 * there are some: one without an address asks the server for it, which can take minutes to fail. The
 * answer then only has what ended since.
 */
export function reconcile(
  context: DoorContext,
  onCompared?: (settled: Settled) => void,
): Promise<Settled | undefined> {
  comparison ??= compareWithNative(context, onCompared).finally(() => {
    comparison = undefined;
    endReading();
  });
  return comparison;
}
