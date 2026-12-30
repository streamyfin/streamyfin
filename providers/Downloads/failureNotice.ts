import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { toast } from "sonner-native";
import { DOWNLOAD_FAILURE_TOAST_DURATION_MS } from "@/constants/Downloads";
import type { DownloadFailureReason } from "./downloadErrors";
import {
  getNotificationContent,
  sendDownloadNotification,
} from "./notifications";
import { getDownloadToastId } from "./utils";

/**
 * Tells the user a download failed and why. The toast that said it started is no longer true:
 * the notification takes over, or, when it cannot be shown, the reason takes the toast's place.
 */
export async function notifyDownloadFailure(
  itemId: string,
  item: BaseItemDto,
  reason: DownloadFailureReason,
  t: TFunction,
): Promise<void> {
  const { title, body } = getNotificationContent(item, t, reason);
  const toastId = getDownloadToastId(itemId);
  if (await sendDownloadNotification(title, body)) {
    toast.dismiss(toastId);
    return;
  }
  toast.error(title, {
    id: toastId,
    description: body,
    duration: DOWNLOAD_FAILURE_TOAST_DURATION_MS,
  });
}
