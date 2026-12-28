import { LEGACY_DOWNLOADS_KEY } from "@/constants/Downloads";
import { writeErrorLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import type { DownloadedItem } from "../types";

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object";

const valuesOf = (section: unknown): unknown[] =>
  isObject(section) ? Object.values(section) : [];

const read = (entry: unknown, key: string): unknown =>
  isObject(entry) ? entry[key] : undefined;

/**
 * Every finished download in the previous database, as it was stored: on iOS its paths can name
 * a container the app has left since. Only reads: that database is the backup of this store.
 * A section it lacks and an entry that is not a download are stepped over.
 */
export function readLegacyDownloads(): DownloadedItem[] {
  const stored = storage.getString(LEGACY_DOWNLOADS_KEY);
  if (!stored) return [];

  let database: unknown;
  try {
    database = JSON.parse(stored);
  } catch (error) {
    writeErrorLog("The previous downloads database cannot be read", error);
    return [];
  }

  const episodes = valuesOf(read(database, "series"))
    .flatMap((series) => valuesOf(read(series, "seasons")))
    .flatMap((season) => valuesOf(read(season, "episodes")));
  return [
    ...valuesOf(read(database, "movies")),
    ...episodes,
    ...valuesOf(read(database, "other")),
  ].filter((entry) => isObject(read(entry, "item"))) as DownloadedItem[];
}
