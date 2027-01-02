import {
  NOTIFICATION_FAMILIES,
  PLAYBACK_NOTIFICATION_CHANNEL,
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
  // Kotlin has no translations. Whoever comes first creates it, so it is described as it is
  // there: quiet and without a badge. The channel of the download progress is not here: the
  // labels of each download name it (providers/Downloads/liveActivity.ts).
  await notifications.setNotificationChannelAsync(
    PLAYBACK_NOTIFICATION_CHANNEL,
    {
      name: t("player.playback_channel_name"),
      description: t("player.playback_channel_description"),
      importance: notifications.AndroidImportance.LOW,
      showBadge: false,
    },
  );
};
