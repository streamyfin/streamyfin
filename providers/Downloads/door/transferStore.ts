import type { Bitrate } from "@/components/BitrateSelector";
import { DOWNLOAD_TRANSFER_KEY_PREFIX } from "@/constants/Downloads";
import type { DownloadActivityMetadata } from "@/modules/background-downloader";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";

/** What it takes to hand a title over to native and its record does not say. */
export interface Transfer {
  /** Holds the user's token: never logged as it is. */
  url: string;
  /** The native task, once this process knows it. Never on the disk. */
  taskId?: number;
  /** Whether the response said how long it is, known from its first progress event. */
  hasContentLength?: boolean;
  deviceId: string;
  maxBitrate: Bitrate;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  activityMetadata?: DownloadActivityMetadata;
}

/**
 * The tasks by record, for this process only. Android numbers them again in each one: read back
 * from the disk, a number could be the one of another title, which a cancel would stop. The first
 * events and the comparison with native say the new ones.
 */
const tasks = new Map<string, number>();

/** The last request for an address by record, until its transfer goes. */
const renewals = new Map<string, symbol>();

const keyOf = (recordId: string) =>
  `${DOWNLOAD_TRANSFER_KEY_PREFIX}${recordId}`;

/** Undefined also for one that cannot be read: its address has to be built again either way. */
export function getTransfer(recordId: string): Transfer | undefined {
  const stored = storage.getString(keyOf(recordId));
  if (stored === undefined) return undefined;
  try {
    const transfer = JSON.parse(stored) as Transfer | null;
    return transfer?.url
      ? { ...transfer, taskId: tasks.get(recordId) }
      : undefined;
  } catch {
    // Without the error: its message can quote the address.
    writeErrorLog("Skipped a transfer that cannot be read", { recordId });
    return undefined;
  }
}

export function putTransfer(
  recordId: string,
  { taskId, ...transfer }: Transfer,
): void {
  // First: a phone too full to save the rest can still cancel the right transfer.
  if (taskId === undefined) tasks.delete(recordId);
  else tasks.set(recordId, taskId);
  storage.set(keyOf(recordId), JSON.stringify(transfer));
}

/**
 * Says that a new address is being asked for, which makes any older request for this record late.
 *
 * @returns whether this request is still the last one. Deleting the transfer, as when the title is
 * cancelled or refused, makes it late too.
 */
export function startRenewal(recordId: string): () => boolean {
  const renewal = Symbol(recordId);
  renewals.set(recordId, renewal);
  return () => renewals.get(recordId) === renewal;
}

export function deleteTransfer(recordId: string): void {
  tasks.delete(recordId);
  renewals.delete(recordId);
  storage.remove(keyOf(recordId));
}

export function listTransferIds(): string[] {
  return storage
    .getAllKeys()
    .filter((key) => key.startsWith(DOWNLOAD_TRANSFER_KEY_PREFIX))
    .map((key) => key.slice(DOWNLOAD_TRANSFER_KEY_PREFIX.length));
}

/** Drops what is in memory, so a spec reads the storage again as a new launch would. */
export function resetTransferTasks(): void {
  tasks.clear();
  renewals.clear();
}
