import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { FILE_MISSING_ERROR, toRecord } from "./downloadedItem";
import { readLegacyDownloads } from "./legacy";
import { getRecord, putRecord, putRequest } from "./store";

export interface CarryOverResult {
  read: number;
  created: number;
  /** Titles that were already in the store, or settled before they could be. */
  skipped: number;
  /** Titles without an item id, or too damaged to read. */
  invalid: number;
  /** Ids of the records created for a title whose file is gone. */
  missingFiles: string[];
}

/**
 * Gives every finished download of the previous database a record and the request that wants it.
 *
 * The files stay where they are, under the name they have, and the previous database is only
 * read. A title whose file is gone becomes a failed record rather than disappear.
 *
 * A title already in the store is skipped, so a run that was cut in the middle, or that threw
 * because the storage refused a write, is finished by another. Once a run returns, the caller
 * must not start one again: a title deleted since is still in the previous database. Those
 * deleted or downloaded again before it could return are in `settled`, and count as skipped.
 */
export function carryOverLegacyVideo(
  settled: ReadonlySet<string> = new Set(),
): CarryOverResult {
  const counts = { read: 0, created: 0, skipped: 0, invalid: 0 };
  const missing = new Set<string>();
  const now = Date.now();

  for (const download of readLegacyDownloads()) {
    counts.read++;
    const itemId = download.item.Id;
    if (!itemId) {
      counts.invalid++;
      continue;
    }
    if (settled.has(itemId)) {
      counts.skipped++;
      continue;
    }

    let converted: ReturnType<typeof toRecord>;
    try {
      converted = toRecord(download, itemId, now);
    } catch (error) {
      writeErrorLog("Could not carry over a downloaded title", error);
      counts.invalid++;
      continue;
    }

    const { record, request } = converted;
    const existing = getRecord(record.id);
    // Episodes were filed by number, so one renumbered on the server can be there twice, and
    // only one of the two entries may have its file.
    const isFound =
      existing?.lastError?.code === FILE_MISSING_ERROR &&
      record.state === "done";
    if (existing) counts.skipped++;
    else counts.created++;
    if (record.state === "failed" && !existing) missing.add(record.id);
    if (isFound) missing.delete(record.id);

    const isLinked = existing?.wantedBy.includes(request.id);
    if (isLinked && !isFound) continue;
    // Two entries of one title can ask for it under two names, so the request is kept whichever
    // of them the record is made from. The record goes last: it is what the next run looks for.
    putRequest(request);
    putRecord({
      ...(existing && !isFound ? existing : record),
      wantedBy: [...new Set([...(existing?.wantedBy ?? []), request.id])],
    });
  }

  writeInfoLog("Carried finished downloads over to the new store", {
    ...counts,
    missing: missing.size,
  });
  return { ...counts, missingFiles: [...missing] };
}
