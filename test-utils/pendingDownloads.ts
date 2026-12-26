import { LEGACY_PENDING_DOWNLOADS_KEY } from "@/constants/Downloads";
import type { PendingDownload } from "@/providers/Downloads/pendingDownloads";
import { storage } from "@/utils/mmkv";

/** Leaves a download in flight the way a version before the store did. */
export function savePendingDownload(record: PendingDownload): void {
  const saved = storage.getString(LEGACY_PENDING_DOWNLOADS_KEY) ?? "{}";
  storage.set(
    LEGACY_PENDING_DOWNLOADS_KEY,
    JSON.stringify({ ...JSON.parse(saved), [record.itemId]: record }),
  );
}
