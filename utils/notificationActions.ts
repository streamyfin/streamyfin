import type { Api } from "@jellyfin/sdk";
import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  ACTION_PAUSE_HOURS,
  ITEM_ID,
  NOTIFICATION_ACTIONS,
  NOTIFICATION_CATEGORIES,
} from "@/constants/Notifications";
import {
  type MyNotifications,
  muteShow,
  pauseNotifications,
} from "./notificationPreferences";

const TITLES: Record<string, string> = {
  [NOTIFICATION_ACTIONS.pause]: "home.settings.notifications.actions.pause",
  [NOTIFICATION_ACTIONS.muteShow]:
    "home.settings.notifications.actions.mute_show",
};

type CategoryApi = {
  setNotificationCategoryAsync: (
    id: string,
    actions: {
      identifier: string;
      buttonTitle: string;
      options: { opensAppToForeground: boolean };
    }[],
  ) => Promise<unknown> | unknown;
};

/** Declares the buttons of each category, or renames them in the app's language. */
export const registerNotificationCategories = async (
  notifications: CategoryApi,
  t: (key: string) => string,
): Promise<void> => {
  // One after the other: on iOS each call reads the categories and writes them back, and two
  // at once on a first start can both read none and keep only one.
  for (const [category, actions] of Object.entries(NOTIFICATION_CATEGORIES)) {
    await notifications.setNotificationCategoryAsync(
      category,
      actions.map((action) => ({
        identifier: action,
        buttonTitle: t(TITLES[action]),
        // A button that leaves the app closed is never heard on iOS once the app was
        // killed, so each one opens it to be carried out.
        options: { opensAppToForeground: true },
      })),
    );
  }
};

type ActionResponse = {
  actionIdentifier: string;
  notification: { request: { content: { data?: Record<string, unknown> } } };
};

const sameId = (theirs: unknown, ours: string | null | undefined): boolean => {
  // Not said by an older plugin, or not known here: nothing to tell them apart by.
  if (typeof theirs !== "string" || !ours) return true;
  const bare = (id: string) => id.replaceAll("-", "").toLowerCase();
  return bare(theirs) === bare(ours);
};

/**
 * Whether a notification came from another server or account than the one signed in. Its
 * buttons change the choices of whoever it was sent to, so they are not carried out here.
 */
export const isForAnotherAccount = (
  { notification }: ActionResponse,
  user: Pick<UserDto, "Id" | "ServerId"> | null,
): boolean => {
  const { data } = notification.request.content;
  // No account to compare with: one that names its own is not known to be for this one.
  if (!user)
    return (
      typeof data?.serverId === "string" || typeof data?.userId === "string"
    );
  return (
    !sameId(data?.serverId, user.ServerId) || !sameId(data?.userId, user.Id)
  );
};

/**
 * Carries out a notification button: which one it was and the choices the server answered
 * with, or null for none.
 */
export const handleNotificationAction = async (
  response: ActionResponse,
  api: Api,
): Promise<{ done: "paused" | "muted"; mine: MyNotifications } | null> => {
  switch (response.actionIdentifier) {
    case NOTIFICATION_ACTIONS.pause:
      return {
        done: "paused",
        mine: await pauseNotifications(api, ACTION_PAUSE_HOURS),
      };
    case NOTIFICATION_ACTIONS.muteShow: {
      // Anyone with the device's push token can send a notification, so its data is only
      // used when it is what the plugin puts there.
      const seriesId = response.notification.request.content.data?.seriesId;
      if (typeof seriesId !== "string" || !ITEM_ID.test(seriesId)) return null;
      return { done: "muted", mine: await muteShow(api, seriesId) };
    }
    default:
      return null;
  }
};
