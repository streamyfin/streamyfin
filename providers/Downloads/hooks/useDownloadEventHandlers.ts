import { File } from "expo-file-system";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import {
  DOWNLOAD_FAILURE_TOAST_DURATION_MS,
  FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS,
} from "@/constants/Downloads";
import type {
  DownloadCompleteEvent,
  DownloadErrorEvent,
  DownloadPausedEvent,
  DownloadProgressEvent,
  DownloadStartedEvent,
} from "@/modules";
import { BackgroundDownloader } from "@/modules";
import {
  expectedDownloadSize,
  isTruncatedDownload,
} from "@/utils/downloadSize";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import {
  classifyDownloadError,
  downloadFailureReason,
} from "../downloadErrors";
import {
  deletePendingDownloadFiles,
  deleteUnclaimedVideo,
} from "../fileOperations";
import {
  getNotificationContent,
  sendDownloadNotification,
} from "../notifications";
import {
  finalizePendingDownload,
  getPendingDownload,
  removePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
import {
  forgetProgress,
  latestProgress,
  rememberProgress,
} from "../progressCache";
import type { JobStatus } from "../types";
import { filePathToUri, getDownloadToastId } from "../utils";
import {
  addSpeedDataPoint,
  calculateSpeed,
  clearSpeedData,
} from "./useDownloadSpeedCalculator";

interface UseDownloadEventHandlersProps {
  processes: JobStatus[];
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
 * Events are correlated by the `itemId` native echoes back from the metadata passed at enqueue
 * time — no taskId bookkeeping in JS. Events without an `itemId` are not ours (e.g. AudioStorage
 * downloads, which keep their own taskId map) and are ignored. Completion is finalized from the
 * persisted pending record rather than in-memory state, so it also works when the download was
 * enqueued by a previous app session.
 */
export function useDownloadEventHandlers({
  processes,
  updateProcess,
  removeProcess,
  onSuccess,
  onDataChange,
}: UseDownloadEventHandlersProps) {
  const { t } = useTranslation();

  // Handle download started events
  useEffect(() => {
    const startedSub = BackgroundDownloader.addStartedListener(
      (event: DownloadStartedEvent) => {
        const itemId = event.itemId;
        if (!itemId) return;

        const record = getPendingDownload(itemId);
        if (!record) {
          // The record is saved before the download is handed to native, so a video download
          // that starts without one was cancelled while native was starting it. That cancel
          // only had the queue to try, and the download was no longer in it.
          BackgroundDownloader.cancelDownload(event.taskId);
          return;
        }

        // A started event that replaces a task the record still calls downloading is a
        // restart (iOS starts over when saved resume data no longer matches): the old task's
        // progress does not describe the new file, so the card starts from zero. A resume of a
        // paused record keeps its progress -- its resume data continues those bytes.
        const restarted =
          record.status === "downloading" &&
          record.taskId !== undefined &&
          record.taskId !== event.taskId;

        updatePendingDownload(itemId, {
          status: "downloading",
          taskId: event.taskId,
          ...(restarted ? { progress: 0, bytesDownloaded: 0 } : {}),
        });
        updateProcess(itemId, {
          status: "downloading",
          startTime: new Date(),
          // A resumed transfer's first stall window runs from now, not from whenever the
          // previous task last progressed (which the stall check prefers over startTime).
          lastProgressUpdateTime: new Date(),
          ...(restarted
            ? { progress: 0, bytesDownloaded: 0, speed: undefined }
            : {}),
        });
      },
    );

    return () => startedSub.remove();
  }, [updateProcess]);

  // Native paused a download itself: the connection dropped. The card turns into a paused one
  // with its progress, where the error path used to delete the partial file.
  useEffect(() => {
    const pausedSub = BackgroundDownloader.addPausedListener(
      (event: DownloadPausedEvent) => {
        const itemId = event.itemId;
        if (!itemId) return;

        const record = getPendingDownload(itemId);
        // Another transfer of the item, or one cancelled since.
        if (
          !record ||
          (record.taskId !== undefined && record.taskId !== event.taskId)
        ) {
          return;
        }

        // Not kept: iOS could not save the resume data, so resuming starts from the first byte
        // and the card must not promise the old percentage.
        const cached = latestProgress(itemId, event.taskId);
        const latest = event.kept
          ? cached
          : { progress: 0, bytesDownloaded: 0 };
        updatePendingDownload(itemId, {
          status: "paused",
          taskId: undefined,
          interruptedTaskId: event.taskId,
          progress: latest?.progress ?? record.progress,
          bytesDownloaded: latest?.bytesDownloaded ?? record.bytesDownloaded,
          estimatedTotalSizeBytes:
            cached?.estimatedTotalSizeBytes ?? record.estimatedTotalSizeBytes,
        });
        updateProcess(itemId, {
          status: "paused",
          speed: undefined,
          ...(event.kept ? {} : { progress: 0, bytesDownloaded: 0 }),
        });
        clearSpeedData(itemId);
        forgetProgress(itemId);
        toast.info(
          t(
            event.reason === "stale"
              ? "home.downloads.toasts.download_paused_stale"
              : event.kept
                ? "home.downloads.toasts.download_paused_connection_lost"
                : "home.downloads.toasts.download_paused_connection_lost_restart",
            { item: record.item.Name },
          ),
          { id: getDownloadToastId(itemId) },
        );
      },
    );

    return () => pausedSub.remove();
  }, [updateProcess, t]);

  // Track last logged progress per process to avoid spam
  const lastLoggedProgress = useRef<Map<string, number>>(new Map());

  // The delayed card removals below fire seconds after the event that scheduled them, against
  // whatever processes the latest render holds: a mirror ref lets them check the card still
  // shows the attempt that scheduled them (an error card's removal must not take a restarted
  // download's card with it, keyed only by the shared item id).
  const processesRef = useRef(processes);
  useEffect(() => {
    processesRef.current = processes;
  }, [processes]);
  // The terminal paths above remove the pending record before scheduling: a record present at
  // fire time is a restarted attempt's, and a card present in any other status is too --
  // either way the delayed removal is no longer this attempt's to make.
  const removeIfStatus = (itemId: string, status: JobStatus["status"]) => {
    if (getPendingDownload(itemId)) return;
    const current = processesRef.current.find((p) => p.id === itemId);
    if (current && current.status !== status) return;
    removeProcess(itemId);
  };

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

        rememberProgress(processId, {
          taskId: event.taskId,
          progress,
          bytesDownloaded: event.bytesWritten,
          estimatedTotalSizeBytes: estimatedTotalBytes,
        });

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
        const itemId = event.itemId;
        if (!itemId) return;

        const record = getPendingDownload(itemId);
        // The record belongs to another transfer when it is waiting on a different task: the
        // item was cancelled and started again before the first transfer reported back.
        const isStale =
          record?.taskId !== undefined && record.taskId !== event.taskId;
        if (!record || isStale) {
          // Either the download was finalized before this event arrived (reconciliation does
          // that), or it was cancelled while it finished and its video is now a leftover.
          // deleteUnclaimedVideo keeps a file that a download still accounts for.
          deleteUnclaimedVideo(event.filePath);
          return;
        }

        try {
          const videoFile = new File(filePathToUri(event.filePath));
          const videoFileSize = videoFile.info().size || 0;

          console.log(
            `[COMPLETE] Video download complete (${videoFileSize} bytes) for ${record.item.Name}`,
          );

          // A length-less stream that ends early (the server stalls, the
          // stream is cut after its header) is indistinguishable from a
          // complete one to the native layer, which reports completion with
          // only the container header on disk. Anything far below the
          // expected size is that early end: fail the download and delete
          // the file instead of finalizing an unplayable one.
          const expectedBytes = expectedDownloadSize(
            record.mediaSource,
            record.maxBitrate?.value,
            record.item.RunTimeTicks,
          );
          if (isTruncatedDownload(videoFileSize, expectedBytes)) {
            logAndCaptureError(
              "Downloaded file is far smaller than expected",
              new Error(
                `Truncated download: ${videoFileSize} of ~${expectedBytes} bytes`,
              ),
              { itemType: record.item?.Type },
            );
            removePendingDownload(itemId);
            deletePendingDownloadFiles(record);
            updateProcess(itemId, { status: "error" });
            clearSpeedData(itemId);
            forgetProgress(itemId);
            const notificationContent = getNotificationContent(
              record.item,
              t,
              downloadFailureReason(
                "unexpected end of stream",
                !!record.mediaSource.TranscodingUrl,
              ),
            );
            const notified = await sendDownloadNotification(
              notificationContent.title,
              notificationContent.body,
            );
            const toastId = getDownloadToastId(itemId);
            if (notified) {
              toast.dismiss(toastId);
            } else {
              toast.error(notificationContent.title, {
                id: toastId,
                description: notificationContent.body,
                duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
              });
            }
            setTimeout(() => {
              removeIfStatus(itemId, "error");
            }, FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);
            return;
          }

          // In-memory process may carry a live isTranscoding signal derived from progress events;
          // finalize falls back to the media source when it is gone (e.g. after a relaunch).
          const process = processes.find((p) => p.id === itemId);
          finalizePendingDownload(
            record,
            videoFileSize,
            process?.isTranscoding,
          );

          updateProcess(itemId, {
            status: "completed",
            progress: 100,
          });

          const notificationContent = getNotificationContent(record.item, t);
          await sendDownloadNotification(
            notificationContent.title,
            notificationContent.body,
          );

          onSuccess?.();
          onDataChange?.();

          // Clean up speed data when download completes
          clearSpeedData(itemId);
          forgetProgress(itemId);

          // Remove process after short delay
          setTimeout(() => {
            removeIfStatus(itemId, "completed");
          }, 2000);
        } catch (error) {
          // A download that finished on disk gets discarded here — one of
          // the worst silent failures the app has, so always report it.
          // (`record` from the top of the handler — the pending store may
          // already have been cleared by finalizePendingDownload.)
          logAndCaptureError("Handling download completion failed", error, {
            itemType: record.item?.Type,
          });
          removePendingDownload(itemId);
          updateProcess(itemId, { status: "error" });
          clearSpeedData(itemId);
          forgetProgress(itemId);
          removeProcess(itemId);
        }
      },
    );

    return () => completeSub.remove();
  }, [processes, updateProcess, removeProcess, onSuccess, onDataChange, t]);

  // Handle download error events
  useEffect(() => {
    const errorSub = BackgroundDownloader.addErrorListener(
      async (event: DownloadErrorEvent) => {
        const itemId = event.itemId;
        if (!itemId) return;

        const record = getPendingDownload(itemId);
        if (!record) return;

        // Another transfer of the item (cancelled and restarted): deleting by item id would
        // take the new record and its files with it, as the completion handler guards against.
        if (record.taskId !== undefined && record.taskId !== event.taskId) {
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
            itemType: record.item?.Type,
          });
        }

        removePendingDownload(itemId);
        deletePendingDownloadFiles(record);
        updateProcess(itemId, { status: "error" });

        // Clean up speed data
        clearSpeedData(itemId);
        forgetProgress(itemId);

        const notificationContent = getNotificationContent(
          record.item,
          t,
          downloadFailureReason(
            String(event.error),
            !!record.mediaSource.TranscodingUrl,
          ),
        );
        const notified = await sendDownloadNotification(
          notificationContent.title,
          notificationContent.body,
        );
        // The toast that said the download started is no longer true: the notification takes
        // over, or, without notification permission, the reason shows in its place.
        const toastId = getDownloadToastId(itemId);
        if (notified) {
          toast.dismiss(toastId);
        } else {
          toast.error(notificationContent.title, {
            id: toastId,
            description: notificationContent.body,
            duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
          });
        }

        // Remove process after short delay
        setTimeout(() => {
          removeIfStatus(itemId, "error");
        }, FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);
      },
    );

    return () => errorSub.remove();
  }, [updateProcess, removeProcess, t]);
}
