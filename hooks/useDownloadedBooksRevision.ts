import { useSyncExternalStore } from "react";
import {
  getDownloadedBooksRevision,
  onDownloadedBooksChange,
} from "@/utils/audiobooks/storage";

/**
 * Changes each time a downloaded book comes, goes, or stops downloading: a
 * memo that reads the downloaded books lists it among its dependencies.
 */
export const useDownloadedBooksRevision = () =>
  useSyncExternalStore(onDownloadedBooksChange, getDownloadedBooksRevision);
