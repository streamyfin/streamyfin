import {
  deleteRequest,
  getRecord,
  listRecords,
  putRecord,
  putRequest,
} from "./store";
import type {
  DownloadRecord,
  DownloadRequest,
  DownloadRequestKind,
} from "./types";

export function requestId(
  kind: DownloadRequestKind,
  itemId: string,
  mediaSourceId?: string,
): string {
  return [kind, itemId, mediaSourceId].filter(Boolean).join(":");
}

/** Saves a request and marks the records it wants. A record that does not exist is left out. */
export function attachRequest(
  request: DownloadRequest,
  recordIds: string[],
): void {
  putRequest(request);
  for (const id of recordIds) {
    const record = getRecord(id);
    if (!record || record.wantedBy.includes(request.id)) continue;
    putRecord({
      ...record,
      wantedBy: [...record.wantedBy, request.id],
      updatedAt: Date.now(),
    });
  }
}

/**
 * Drops a request and returns the records nothing wants any more. Those records and their files
 * are still there: removing them is up to the caller, which may have a transfer to stop first.
 */
export function detachRequest(requestId: string): DownloadRecord[] {
  const unwanted: DownloadRecord[] = [];
  for (const record of listRecords()) {
    if (!record.wantedBy.includes(requestId)) continue;
    const released = {
      ...record,
      wantedBy: record.wantedBy.filter((id) => id !== requestId),
      updatedAt: Date.now(),
    };
    putRecord(released);
    if (released.wantedBy.length === 0) unwanted.push(released);
  }
  // Last, so that a detach the app was killed in the middle of can be run again.
  deleteRequest(requestId);
  return unwanted;
}
