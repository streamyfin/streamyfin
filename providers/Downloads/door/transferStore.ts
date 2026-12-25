import type { Bitrate } from "@/components/BitrateSelector";
import { DOWNLOAD_TRANSFER_KEY_PREFIX } from "@/constants/Downloads";
import type { DownloadActivityMetadata } from "@/modules/background-downloader";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";

/** What it takes to hand a title over to native and its record does not say. */
export interface Transfer {
  /** Holds the user's token: never logged as it is. */
  url: string;
  /** The native task, once there is one. Android numbers them again in each process. */
  taskId?: number;
  /** Whether the response said how long it is, known from its first progress event. */
  hasContentLength?: boolean;
  deviceId: string;
  maxBitrate: Bitrate;
  audioStreamIndex?: number;
  subtitleStreamIndex?: number;
  activityMetadata?: DownloadActivityMetadata;
}

const keyOf = (recordId: string) =>
  `${DOWNLOAD_TRANSFER_KEY_PREFIX}${recordId}`;

/** Undefined also for one that cannot be read: its address has to be built again either way. */
export function getTransfer(recordId: string): Transfer | undefined {
  const stored = storage.getString(keyOf(recordId));
  if (stored === undefined) return undefined;
  try {
    const transfer = JSON.parse(stored) as Transfer | null;
    return transfer?.url ? transfer : undefined;
  } catch {
    // Without the error: its message can quote the address.
    writeErrorLog("Skipped a transfer that cannot be read", { recordId });
    return undefined;
  }
}

export function putTransfer(recordId: string, transfer: Transfer): void {
  storage.set(keyOf(recordId), JSON.stringify(transfer));
}

export function deleteTransfer(recordId: string): void {
  storage.remove(keyOf(recordId));
}

export function listTransferIds(): string[] {
  return storage
    .getAllKeys()
    .filter((key) => key.startsWith(DOWNLOAD_TRANSFER_KEY_PREFIX))
    .map((key) => key.slice(DOWNLOAD_TRANSFER_KEY_PREFIX.length));
}
