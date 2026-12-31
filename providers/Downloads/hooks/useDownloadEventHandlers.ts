import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS } from "@/constants/Downloads";
import BackgroundDownloader, {
  type DownloadCompleteEvent,
  type DownloadErrorEvent,
  type DownloadProgressEvent,
} from "@/modules/background-downloader";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import { isTranscoded } from "../door/handOver";
import {
  applyCompleted,
  applyError,
  applyLength,
  applyRetrying,
  applyStarted,
} from "../door/nativeEvents";
import { currentDoorContext } from "../door/openings";
import { isOver, listJobs } from "../door/processes";
import {
  classifyDownloadError,
  type DownloadFailureReason,
  downloadFailureReason,
  recordFailureReason,
} from "../downloadErrors";
import { failureCode } from "../engine/transitions";
import { notifyDownloadFailure } from "../failureNotice";
import {
  getNotificationContent,
  sendDownloadNotification,
} from "../notifications";
import type { DownloadRecord } from "../store/types";
import type { JobStatus } from "../types";
import {
  addSpeedDataPoint,
  calculateSpeed,
  clearSpeedData,
} from "./useDownloadSpeedCalculator";

interface UseDownloadEventHandlersProps {
  processes: JobStatus[];
  setProcesses: (updater: (prev: JobStatus[]) => JobStatus[]) => void;
  updateProcess: (
    processId: string,
    updater: Partial<JobStatus> | ((current: JobStatus) => Partial<JobStatus>),
  ) => void;
  removeProcess: (id: string) => void;
  onSuccess?: () => void;
  onDataChange?: () => void;
}

/**
 * Hook to set up download event listeners (progress, complete, error, started).
 *
 * What an event means for a download is up to the door, which goes by the store: this works too
 * for a download asked for by an earlier session of the app. Here, the cards follow and the user is
 * told. Events without an `itemId` are not ours: AudioStorage follows its own tasks.
 */
export function useDownloadEventHandlers({
  processes,
  setProcesses,
  updateProcess,
  removeProcess,
  onSuccess,
  onDataChange,
}: UseDownloadEventHandlersProps) {
  const { t } = useTranslation();

  // The tasks whose response is known to have a length or not, to note it once and not at every event.
  const lengthNoted = useRef<Set<number>>(new Set());

  // The cards as they are when a timer fires, not when it was set.
  const cards = useRef(processes);
  cards.current = processes;

  const findCard = useCallback(
    (itemId: string) => cards.current.find(({ id }) => id === itemId),
    [],
  );

  // Takes a card that shows how its download ended off the screen, after a short delay.
  const removeCardLater = useCallback(
    (itemId: string, ended: JobStatus | undefined, delayMs: number) => {
      setTimeout(() => {
        // The item can have been started again since: that card is another download's. At launch a
        // download can end before its card is drawn, and only its status tells then.
        const card = findCard(itemId);
        const isNewStart = ended
          ? card?.timestamp !== ended.timestamp
          : card && !isOver(card);
        if (card && isNewStart) return;
        removeProcess(itemId);
      }, delayMs);
    },
    [findCard, removeProcess],
  );

  // Tells that a download failed, whether native said so or its finished file did.
  const failDownload = useCallback(
    async (record: DownloadRecord, reason: DownloadFailureReason) => {
      const { itemId, media } = record;
      const failedCard = findCard(itemId);
      updateProcess(itemId, { status: "error" });
      clearSpeedData(itemId);

      if (media) await notifyDownloadFailure(itemId, media.item, reason, t);
      removeCardLater(
        itemId,
        failedCard,
        FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS,
      );
    },
    [updateProcess, findCard, removeCardLater, t],
  );

  // Handle downloads that start, or wait for their next try
  useEffect(() => {
    const startedSub = BackgroundDownloader.addStartedListener((event) => {
      // Each try has a response of its own.
      lengthNoted.current.delete(event.taskId);
      if (applyStarted(event, currentDoorContext())) setProcesses(listJobs);
    });
    const retryingSub = BackgroundDownloader.addRetryingListener((event) => {
      if (applyRetrying(event, currentDoorContext())) setProcesses(listJobs);
    });

    return () => {
      startedSub.remove();
      retryingSub.remove();
    };
  }, [setProcesses]);

  // Track last logged progress per process to avoid spam
  const lastLoggedProgress = useRef<Map<string, number>>(new Map());
  // Handle download progress events
  useEffect(() => {
    const progressSub = BackgroundDownloader.addProgressListener(
      (event: DownloadProgressEvent) => {
        const processId = event.itemId;
        if (!processId) {
          return;
        }

        // Validate event data before processing
        if (
          typeof event.bytesWritten !== "number" ||
          event.bytesWritten < 0 ||
          !Number.isFinite(event.bytesWritten)
        ) {
          return;
        }

        if (
          typeof event.progress !== "number" ||
          event.progress < 0 ||
          event.progress > 1 ||
          !Number.isFinite(event.progress)
        ) {
          return;
        }

        // Add data point and calculate speed (validation happens inside)
        addSpeedDataPoint(processId, event.bytesWritten);
        const speed = calculateSpeed(processId);

        // Determine if transcoding based on whether server provides total size
        const isTranscoding = !(
          event.totalBytes > 0 && Number.isFinite(event.totalBytes)
        );

        if (!lengthNoted.current.has(event.taskId) && applyLength(event)) {
          lengthNoted.current.add(event.taskId);
        }

        // Calculate total size - use actual from server or estimate from bitrate
        let estimatedTotalBytes: number | undefined;
        if (!isTranscoding) {
          // Server provided total size (direct download)
          estimatedTotalBytes = event.totalBytes;
        } else {
          // Transcoding - estimate from bitrate
          const process = processes.find((p) => p.id === processId);
          if (process) {
            const { estimateTranscodeSize } = require("@/utils/downloadSize");
            estimatedTotalBytes = estimateTranscodeSize(
              process.maxBitrate.value,
              process.mediaSource?.Bitrate,
              process.item.RunTimeTicks,
            );
          }
        }

        // Calculate progress - use native progress if available, otherwise calculate from bytes
        let progress: number;
        if (event.progress > 0) {
          // Server provided total size, use native progress
          progress = Math.min(Math.floor(event.progress * 100), 99);
        } else if (estimatedTotalBytes && event.bytesWritten > 0) {
          // Calculate progress from estimated size
          progress = Math.min(
            Math.floor((event.bytesWritten / estimatedTotalBytes) * 100),
            99,
          );
        } else {
          // No way to calculate progress
          progress = 0;
        }

        // Only log when crossing 10% milestones (not on every update at that milestone)
        const lastProgress = lastLoggedProgress.current.get(processId) ?? -1;
        const progressMilestone = Math.floor(progress / 10) * 10;
        const lastMilestone = Math.floor(lastProgress / 10) * 10;

        // Log when crossing a milestone, or when first hitting 99%
        const shouldLog =
          progressMilestone !== lastMilestone ||
          (progress === 99 && lastProgress < 99);

        if (shouldLog) {
          console.log(
            `[DPL] ${processId.slice(0, 8)}... ${progress}% (${(event.bytesWritten / 1024 / 1024).toFixed(0)}/${estimatedTotalBytes ? (estimatedTotalBytes / 1024 / 1024).toFixed(0) : "?"}MB @ ${speed ? (speed / 1024 / 1024).toFixed(1) : "?"}MB/s)`,
          );
          lastLoggedProgress.current.set(processId, progress);
        }

        // Update state (native layer already throttles events to every 500ms)
        updateProcess(processId, {
          progress,
          bytesDownloaded: event.bytesWritten,
          lastProgressUpdateTime: new Date(),
          speed,
          estimatedTotalSizeBytes: estimatedTotalBytes,
          isTranscoding,
        });
      },
    );

    return () => progressSub.remove();
  }, [updateProcess, processes]);

  // Handle download completion events
  useEffect(() => {
    const completeSub = BackgroundDownloader.addCompleteListener(
      async (event: DownloadCompleteEvent) => {
        // Nothing for one that was cancelled as it ended, nor for one that could not be saved: its
        // card stays, and the next opening of the app settles it.
        const record = await applyCompleted(event, currentDoorContext(), () =>
          setProcesses(listJobs),
        );
        if (!record?.media) return;
        const { itemId, media } = record;
        if (record.state === "failed") {
          await failDownload(record, recordFailureReason(record));
          return;
        }
        // Its conversion ended short: it starts over, or stays paused.
        if (record.state !== "done") {
          setProcesses(listJobs);
          return;
        }

        console.log(`[COMPLETE] Video download complete: ${media.item.Name}`);
        const finishedCard = findCard(itemId);
        updateProcess(itemId, { status: "completed", progress: 100 });
        clearSpeedData(itemId);
        removeCardLater(itemId, finishedCard, 2000);

        const { title, body } = getNotificationContent(media.item, t);
        await sendDownloadNotification(title, body);
        onSuccess?.();
        onDataChange?.();
      },
    );

    return () => completeSub.remove();
  }, [
    updateProcess,
    findCard,
    removeCardLater,
    failDownload,
    setProcesses,
    onSuccess,
    onDataChange,
    t,
  ]);

  // Handle download error events
  useEffect(() => {
    const errorSub = BackgroundDownloader.addErrorListener(
      async (event: DownloadErrorEvent) => {
        const record = await applyError(event, currentDoorContext(), () =>
          setProcesses(listJobs),
        );
        if (!record) return;
        // Refused once, and handed over again with a new address.
        if (record.state !== "failed") {
          setProcesses(listJobs);
          return;
        }

        // User-environment failures stay in the local log; the rest is
        // reported once per distinct error per session, however many queued
        // items fail the same way. The scrubbers redact any scheme-less
        // host/IP the native message embeds.
        const errorClass = classifyDownloadError(String(event.error));
        if (errorClass.kind === "environment") {
          writeToLog("WARN", "Download failed (user environment)", event.error);
        } else {
          logAndCaptureError("Download failed", errorClass.detail, {
            itemType: record.media?.item.Type,
          });
        }

        // Refused, then given a second try that ended for a reason of its own: only the record has it.
        const isFromEvent =
          record.lastError?.code ===
          failureCode(event.failure ?? { kind: "other" });
        await failDownload(
          record,
          isFromEvent
            ? downloadFailureReason(String(event.error), isTranscoded(record))
            : recordFailureReason(record),
        );
      },
    );

    return () => errorSub.remove();
  }, [failDownload, setProcesses]);
}
