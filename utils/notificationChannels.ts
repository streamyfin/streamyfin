import {
  NATIVE_NOTIFICATION_CHANNELS,
  NOTIFICATION_FAMILIES,
} from "@/constants/Notifications";

/**
 * The Android channels, one per family the plugin sends. The person can tune each in the
 * system settings; once created, only they can change how loud it is.
 */
export const NOTIFICATION_CHANNELS = [
  {
    id: NOTIFICATION_FAMILIES.newContent,
    nameKey: "home.settings.notifications.channels.new_content",
    important: false,
  },
  {
    id: NOTIFICATION_FAMILIES.requests,
    nameKey: "home.settings.notifications.channels.requests",
    important: false,
  },
  {
    id: NOTIFICATION_FAMILIES.account,
    nameKey: "home.settings.notifications.channels.account",
    important: true,
  },
  {
    id: NOTIFICATION_FAMILIES.serverAlerts,
    nameKey: "home.settings.notifications.channels.server_alerts",
    // Someone signing in or starting to play is among them, many times a day.
    important: false,
  },
] as const;

/**
 * The channels of the native modules, which have no translations. Whoever comes first creates
 * them, so they are described here as they are there: quiet and without a badge.
 */
export const NATIVE_CHANNELS = [
  {
    id: NATIVE_NOTIFICATION_CHANNELS.downloadProgress,
    nameKey: "home.downloads.downloads_title",
    descriptionKey: "home.downloads.notification_channel_description",
  },
  {
    id: NATIVE_NOTIFICATION_CHANNELS.playback,
    nameKey: "player.playback_channel_name",
    descriptionKey: "player.playback_channel_description",
  },
] as const;

type ChannelApi = {
  setNotificationChannelAsync: (
    id: string,
    channel: {
      name: string;
      importance: number;
      description?: string;
      showBadge?: boolean;
    },
  ) => Promise<unknown> | unknown;
  AndroidImportance: { LOW: number; DEFAULT: number; HIGH: number };
};

/** Creates the channels, or renames them in the app's language when they exist. */
export const createNotificationChannels = async (
  notifications: ChannelApi,
  t: (key: string) => string,
): Promise<void> => {
  for (const channel of NOTIFICATION_CHANNELS) {
    await notifications.setNotificationChannelAsync(channel.id, {
      name: t(channel.nameKey),
      importance: channel.important
        ? notifications.AndroidImportance.HIGH
        : notifications.AndroidImportance.DEFAULT,
    });
  }
  for (const channel of NATIVE_CHANNELS) {
    await notifications.setNotificationChannelAsync(channel.id, {
      name: t(channel.nameKey),
      description: t(channel.descriptionKey),
      importance: notifications.AndroidImportance.LOW,
      showBadge: false,
    });
  }
};
