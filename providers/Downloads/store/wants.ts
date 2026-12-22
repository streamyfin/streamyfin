import {
  deleteRequest,
  getRecord,
  getRequest,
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

/** A record can still name a request that is gone, or that was never saved. */
const isWanted = ({ wantedBy }: DownloadRecord): boolean =>
  wantedBy.some((id) => getRequest(id) !== undefined);

/** Takes the request off the records that name it, or off the `only` ones, and returns those. */
function releaseRecords(
  requestId: string,
  only: (record: DownloadRecord) => boolean = () => true,
): DownloadRecord[] {
  const released = listRecords()
    .filter((record) => record.wantedBy.includes(requestId) && only(record))
    .map((record) => ({
      ...record,
      wantedBy: record.wantedBy.filter((id) => id !== requestId),
      updatedAt: Date.now(),
    }));
  for (const record of released) putRecord(record);
  return released;
}

/**
 * Marks the records a request wants, then saves it. A record that does not exist is left out.
 *
 * The request goes last: if the app is killed on the way, what is left is a request nobody
 * sees, and not a saved one whose titles could be deleted because they do not name it.
 */
export function attachRequest(
  request: DownloadRequest,
  recordIds: string[],
): void {
  // Named by a request that is not saved: a detach was cut before it got to them. Saving the
  // request again must not take them back.
  if (!getRequest(request.id)) {
    releaseRecords(request.id, ({ id }) => !recordIds.includes(id));
  }
  for (const id of recordIds) {
    const record = getRecord(id);
    if (!record || record.wantedBy.includes(request.id)) continue;
    putRecord({
      ...record,
      wantedBy: [...record.wantedBy, request.id],
      updatedAt: Date.now(),
    });
  }
  putRequest(request);
}

/**
 * Drops a request and returns the records nothing wants any more. Those records and their files
 * are still there: removing them is up to the caller, which may have a transfer to stop first.
 * If the app is killed before it does, {@link listUnwantedRecords} finds them again.
 */
export function detachRequest(requestId: string): DownloadRecord[] {
  // First, so that a record this did not get to is already unwanted.
  deleteRequest(requestId);
  const released = releaseRecords(requestId);
  return released.filter((record) => !isWanted(record));
}

/** Every record no saved request wants: what an interrupted removal left behind. */
export function listUnwantedRecords(): DownloadRecord[] {
  return listRecords().filter((record) => !isWanted(record));
}
