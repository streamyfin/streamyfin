import { Notifications } from "@/utils/notifications";

/**
 * Puts a number on the app icon, 0 takes it off.
 *
 * A number the icon already has is left alone: on Android, setting 0
 * dismisses every notification of the app.
 */
export const setAppBadge = async (count: number): Promise<void> => {
  if (!Notifications) return;
  if ((await Notifications.getBadgeCountAsync()) === count) return;
  await Notifications.setBadgeCountAsync(count);
};
