import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { FILE_MISSING_ERROR, toRecord } from "./downloadedItem";
import { readLegacyDownloads } from "./legacy";
import { getRecord, putRecord, putRequest } from "./store";

export interface CarryOverResult {
  read: number;
  created: number;
  /** Titles that were already in the store, or deleted before they could be. */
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
 * deleted before it could return are named in `deleted`, and count as skipped.
 */
export function carryOverLegacyVideo(
  deleted: ReadonlySet<string> = new Set(),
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
    if (deleted.has(itemId)) {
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
    if (existing) {
      counts.skipped++;
      // Episodes were filed by number, so one renumbered on the server can be there twice, and
      // only one of the two entries has its file.
      const isFound =
        existing.lastError?.code === FILE_MISSING_ERROR &&
        record.state === "done";
      if (!isFound) continue;
      missing.delete(record.id);
    } else {
      counts.created++;
      if (record.state === "failed") missing.add(record.id);
    }
    // The record goes last: it is what the next run looks for.
    putRequest(request);
    const wantedBy = new Set([
      ...(existing?.wantedBy ?? []),
      ...record.wantedBy,
    ]);
    putRecord({ ...record, wantedBy: [...wantedBy] });
  }

  writeInfoLog("Carried finished downloads over to the new store", {
    ...counts,
    missing: missing.size,
  });
  return { ...counts, missingFiles: [...missing] };
}
