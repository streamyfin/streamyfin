import { addFinishedRecord } from "@/providers/Downloads/database";
import { toRecord } from "@/providers/Downloads/store/downloadedItem";
import { putRequest } from "@/providers/Downloads/store/store";
import type { DownloadedItem } from "@/providers/Downloads/types";

/** Lists a title as downloaded, asked for on its own. Returns those it takes the place of. */
export function addDownloadedItem(download: DownloadedItem): DownloadedItem[] {
  const itemId = download.item.Id;
  if (!itemId) return [];
  const { record, request } = toRecord(download, itemId, Date.now());
  putRequest(request);
  return addFinishedRecord(record);
}
