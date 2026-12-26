import { File } from "expo-file-system";
import { DOWNLOAD_PART_FILE_SUFFIX } from "@/constants/Downloads";
import BackgroundDownloader, {
  type DownloadActivityMetadata,
  managedDownload,
} from "@/modules/background-downloader";
import { writeErrorLog } from "@/utils/log";
import { engineResume } from "../engine/resume";
import { resolveFileUri } from "../store/files";
import type { DownloadRecord } from "../store/types";
import { filePathToUri, isPlainFileName, uriToFilePath } from "../utils";
import { getTransfer, putTransfer, type Transfer } from "./transferStore";

/** Whether the server converts the file. Such a transfer has no byte to resume from. */
export const isTranscoded = ({ media }: DownloadRecord): boolean =>
  !!media?.mediaSource.TranscodingUrl;

/**
 * Where native writes the video of a record, which is also what it knows the download by. Throws
 * for a name that is not a plain one: this path is written to, and later deleted.
 */
export function destinationPathOf({ files }: DownloadRecord): string {
  const video = files.find(({ role }) => role === "media");
  if (!video || !isPlainFileName(video.relativePath)) {
    throw new Error("The download has no safe video file name");
  }
  return uriToFilePath(resolveFileUri(video));
}

/** The video of a record, once there is one under its own name. */
export function videoOf(record: DownloadRecord): File | undefined {
  try {
    const file = new File(filePathToUri(destinationPathOf(record)));
    return file.exists && file.size ? file : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What an unfinished title takes on the device. Android has the bytes next to the final name; iOS
 * keeps them to itself, and only the record says how many there were when it last stopped.
 */
export function bytesOnDevice(record: DownloadRecord): number {
  const { keptBytes } = engineResume(record);
  try {
    const path = destinationPathOf(record);
    const partial = new File(
      filePathToUri(`${path}${DOWNLOAD_PART_FILE_SUFFIX}`),
    );
    return videoOf(record)?.size ?? (partial.exists ? partial.size : keptBytes);
  } catch {
    return keptBytes;
  }
}

/** Whether native writes this record to `path`. Only the name counts: iOS can move the container. */
export const isTransferOf = (record: DownloadRecord, path: string): boolean =>
  path.split("/").pop() === destinationPathOf(record).split("/").pop();

/** Its item id is what native echoes in every event, so there is always one to send. */
const minimalMetadata = ({
  itemId,
  media,
}: DownloadRecord): DownloadActivityMetadata => ({
  itemId,
  title: media?.item.Name ?? "",
  subtitle: "",
  labels: {},
});

function keepTask(recordId: string, url: string, taskId: number): void {
  const current = getTransfer(recordId);
  // Cancelled, or asked for again, while native was answering.
  if (current?.url !== url) return;
  const known = taskId === -1 ? undefined : taskId;
  if (current.taskId === known) return;
  try {
    putTransfer(recordId, { ...current, taskId: known });
  } catch (error) {
    // Native has the download by now, and its list says the task at the next opening.
    writeErrorLog("Could not note the task of a download", error);
  }
}

/**
 * Drops what the response of an earlier transfer said of its length: a file cut short is told by
 * it, and the next response says its own.
 */
function forgetLength(recordId: string, url: string): void {
  const current = getTransfer(recordId);
  if (current?.url !== url || current.hasContentLength === undefined) return;
  try {
    putTransfer(recordId, { ...current, hasContentLength: undefined });
  } catch (error) {
    // The first progress of the new transfer corrects it.
    writeErrorLog("Could not forget the length of a download", error);
  }
}

export interface HandOverOptions {
  /** Native has the title already, and only gets its request again. */
  isInNative?: boolean;
}

/**
 * What native may resume from. iOS keeps the smaller of this and its own count, and deletes the
 * bytes for a 0. It is right about a title it has: the record can have missed its last events.
 */
function bytesToKeep(record: DownloadRecord, isInNative: boolean): number {
  if (isTranscoded(record)) return 0;
  return isInNative ? Number.MAX_SAFE_INTEGER : engineResume(record).keptBytes;
}

/**
 * Gives a title to the native queue, which goes on without the app. The only place that does: one
 * already there keeps its place and takes the new address and headers.
 *
 * @returns its task, or -1 for one that waits its turn.
 */
export async function handOver(
  record: DownloadRecord,
  transfer: Transfer,
  headers: Record<string, string> | undefined,
  { isInNative = false }: HandOverOptions = {},
): Promise<number> {
  const transcoded = isTranscoded(record);
  // Before native has it: it can start before it answers.
  if (!isInNative) forgetLength(record.id, transfer.url);
  const taskId = await BackgroundDownloader.enqueueDownload(
    transfer.url,
    destinationPathOf(record),
    transfer.activityMetadata ?? minimalMetadata(record),
    headers,
    managedDownload(
      {
        transcoded,
        keptBytes: bytesToKeep(record, isInNative),
        allowMetered: true,
      },
      // A conversion has one new try in all, whatever broke it.
      transcoded ? record.attempts : 0,
    ),
  );
  keepTask(record.id, transfer.url, taskId);
  return taskId;
}
