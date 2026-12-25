import { t } from "i18next";
import { useEffect } from "react";
import { watchOpenings } from "../door/openings";
import { listJobs } from "../door/processes";
import { recordFailureReason } from "../downloadErrors";
import { notifyDownloadFailure } from "../failureNotice";
import type { JobStatus } from "../types";

interface UseDownloadReconciliationProps {
  setProcesses: (updater: (prev: JobStatus[]) => JobStatus[]) => void;
  onDataChange?: () => void;
}

/**
 * Puts the cards back, and tells how the downloads ended that ended while nobody listened: the app
 * was closed, away, or Android had dropped the screens and kept the JS.
 */
export function useDownloadReconciliation({
  setProcesses,
  onDataChange,
}: UseDownloadReconciliationProps) {
  useEffect(
    () =>
      watchOpenings(({ finished, failed }) => {
        setProcesses(listJobs);
        if (finished.length > 0) onDataChange?.();
        for (const record of failed) {
          if (!record.media) continue;
          // Not the `t` of useTranslation: it changes with the language, and would open again.
          void notifyDownloadFailure(
            record.itemId,
            record.media.item,
            recordFailureReason(record),
            t,
          );
        }
      }),
    [setProcesses, onDataChange],
  );
}
