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
  DownloadProgressEvent,
  DownloadStartedEvent,
} from "@/modules";
import { BackgroundDownloader } from "@/modules";
import { isDownloadIncomplete } from "@/utils/downloadedMedia";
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
  isPendingDownloadCurrent,
  removePendingDownload,
  updatePendingDownload,
} from "../pendingDownloads";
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

        if (!getPendingDownload(itemId)) {
          // The record is saved before the download is handed to native, so a video download
          // that starts without one was cancelled while native was starting it. That cancel
          // only had the queue to try, and the download was no longer in it.
          BackgroundDownloader.cancelDownload(event.taskId);
          return;
        }

        updatePendingDownload(itemId, {
          status: "downloading",
          taskId: event.taskId,
        });
        updateProcess(itemId, { status: "downloading", startTime: new Date() });
      },
    );

    return () => startedSub.remove();
  }, [updateProcess]);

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
          // Undefined, not zero: a stat that failed says nothing about the
          // file, and a zero would have it deleted as empty.
          const videoFileSize = videoFile.info().size ?? undefined;

          console.log(
            `[COMPLETE] Video download complete (${videoFileSize} bytes) for ${record.item.Name}`,
          );

          // A length-less stream that ends early (the server stalls, the
          // stream is cut after its header) is indistinguishable from a
          // complete one to the native layer, which reports completion with
          // only part of the media on disk. The file itself is asked: an
          // exact size when one is known, else its container's timeline.
          // Provably incomplete media fails the download and is deleted
          // instead of being finalized as an unplayable one; anything that
          // cannot be established is kept.
          const incomplete = await isDownloadIncomplete(
            videoFile,
            videoFileSize,
            record.mediaSource,
            record.item.RunTimeTicks,
          );
          // Reading the file awaited: another settlement (a second completion
          // event, the relaunch reconciliation) may have taken the record, or
          // a new download may have replaced it, meanwhile.
          if (!isPendingDownloadCurrent(record, event.taskId)) {
            deleteUnclaimedVideo(event.filePath);
            return;
          }
          if (incomplete) {
            logAndCaptureError(
              "Downloaded file is incomplete",
              new Error(`Incomplete download: ${videoFileSize} bytes`),
              { itemType: record.item?.Type },
            );
            removePendingDownload(itemId);
            deletePendingDownloadFiles(record);
            updateProcess(itemId, { status: "error" });
            clearSpeedData(itemId);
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
              removeProcess(itemId);
            }, FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);
            return;
          }

          // In-memory process may carry a live isTranscoding signal derived from progress events;
          // finalize falls back to the media source when it is gone (e.g. after a relaunch).
          const process = processes.find((p) => p.id === itemId);
          finalizePendingDownload(
            record,
            videoFileSize ?? 0,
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

          // Remove process after short delay
          setTimeout(() => {
            removeProcess(itemId);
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
          removeProcess(itemId);
        }, FAILED_DOWNLOAD_CARD_REMOVAL_DELAY_MS);
      },
    );

    return () => errorSub.remove();
  }, [updateProcess, removeProcess, t]);
}
