import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { Directory, File } from "expo-file-system";
import type { TFunction } from "i18next";
import { Platform } from "react-native";
import {
  DOWNLOAD_LIVE_ACTIVITY_POSTER_HEIGHT,
  DOWNLOAD_STALL_AFTER_MS,
} from "@/constants/Downloads";
import type { DownloadActivityMetadata } from "@/modules/background-downloader";
import BackgroundDownloader from "@/modules/background-downloader";
import { optionsWithOptionalHeaders } from "@/utils/customHeaders";
import { episodeCode } from "@/utils/episodeLabel";
import { getItemImage } from "@/utils/getItemImage";
import { liveActivityPosterFileName } from "./utils";

/**
 * Builds what native shows of a download: the Live Activity on iOS, the notification on Android
 * (`modules/background-downloader/android/.../DownloadNotification.kt`).
 *
 * Both are driven natively, also once the JS runtime is gone. Nothing here can therefore be
 * resolved later — every string and the poster file must be in place before the download starts.
 */

const isSupported = !Platform.isTV;
const hasLiveActivity = Platform.OS === "ios" && isSupported;

/**
 * Title/subtitle for the activity, matching the phrasing `getNotificationContent` uses for the
 * completion notification so the two never disagree. The Android notification has a title alone.
 */
function getActivityText(item: BaseItemDto): {
  title: string;
  subtitle: string;
} {
  if (item.Type === "Episode") {
    const code = episodeCode(item, "", 2);
    const join = (...parts: BaseItemDto["Name"][]) =>
      parts.filter(Boolean).join(" · ");
    return {
      title: hasLiveActivity
        ? item.SeriesName || item.Name || ""
        : join(item.SeriesName, code, item.Name),
      subtitle: join(code, item.Name),
    };
  }

  if (item.Type === "Movie") {
    return {
      title: item.Name || "",
      subtitle: item.ProductionYear ? String(item.ProductionYear) : "",
    };
  }

  return { title: item.Name || "", subtitle: "" };
}

/** Posters staged longer ago than this are from a previous download session and safe to remove. */
const POSTER_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Copies the item's poster into the App Group container. The widget extension runs in its own
 * process and cannot read the app's Documents directory, so the image has to be staged somewhere
 * both can reach.
 *
 * Only stale files are pruned — never the whole directory. When several episodes are queued, each
 * one stages its poster at enqueue time, and the Live Activity still renders the *first* episode's
 * poster while the rest are staged; wiping the directory here deleted it mid-display.
 * Returns `undefined` on any failure — the activity falls back to an SF Symbol.
 */
async function stagePoster(
  item: BaseItemDto,
  api: Api,
): Promise<string | undefined> {
  const directoryPath = BackgroundDownloader.getLiveActivityDirectory();
  if (!directoryPath || !item.Id) return undefined;

  try {
    const image = getItemImage({
      item,
      api,
      kind: "poster",
      // By height alone: a width would let a tall poster past what iOS accepts.
      height: DOWNLOAD_LIVE_ACTIVITY_POSTER_HEIGHT,
    });
    if (!image?.uri) return undefined;

    const directory = new Directory(`file://${directoryPath}`);
    if (!directory.exists) {
      directory.create({ intermediates: true });
    }
    for (const entry of directory.list()) {
      try {
        if (!(entry instanceof File)) continue;
        const modified = entry.info().modificationTime ?? 0;
        // modificationTime has historically been reported in seconds by some backends; treat
        // small values as seconds so a unit change can never mass-delete fresh posters.
        const modifiedMs = modified < 1e12 ? modified * 1000 : modified;
        if (Date.now() - modifiedMs > POSTER_RETENTION_MS) {
          entry.delete();
        }
      } catch {
        // A stale poster we cannot remove is harmless; same-name posters still overwrite.
      }
    }

    const fileName = liveActivityPosterFileName(item);
    await File.downloadFileAsync(
      image.uri as string,
      new File(directory, fileName),
      optionsWithOptionalHeaders({ idempotent: true }, image.headers),
    );

    return fileName;
  } catch (error) {
    console.warn("[LiveActivity] Failed to stage poster:", error);
    return undefined;
  }
}

export async function buildDownloadActivityMetadata({
  item,
  api,
  t,
  estimatedTotalBytes,
}: {
  item: BaseItemDto;
  api: Api;
  t: TFunction;
  estimatedTotalBytes?: number;
}): Promise<DownloadActivityMetadata | undefined> {
  if (!isSupported || !item.Id) return undefined;

  const { title, subtitle } = getActivityText(item);
  const posterFileName = hasLiveActivity
    ? await stagePoster(item, api)
    : undefined;

  return {
    itemId: item.Id,
    title,
    subtitle,
    posterFileName,
    estimatedTotalBytes: estimatedTotalBytes ?? 0,
    stallAfterMs: DOWNLOAD_STALL_AFTER_MS,
    // Resolved here rather than in native code so translations stay in translations/*.json only.
    labels: {
      downloading: t("home.downloads.live_activity.downloading"),
      completed: t("home.downloads.live_activity.completed"),
      failed: t("home.downloads.live_activity.failed"),
      queued: t("home.downloads.live_activity.queued"),
      waiting_server: t("home.downloads.live_activity.waiting_server"),
      no_space: t("home.downloads.live_activity.no_space"),
      stalled: t("home.downloads.stalled"),
      // The name of the notification channel, in the settings of Android.
      channel: t("home.downloads.downloads_title"),
    },
  };
}

export function setDownloadLiveActivityEnabled(enabled: boolean): void {
  if (!hasLiveActivity) return;
  BackgroundDownloader.setLiveActivityEnabled(enabled);
}
