import type { QueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  handleNotificationAction,
  isForAnotherAccount,
} from "@/utils/notificationActions";
import {
  type MyNotifications,
  myNotificationsKey,
} from "@/utils/notificationPreferences";
import { isPlainTap } from "@/utils/notificationRoute";
import { Notifications } from "@/utils/notifications";

type Response = Parameters<typeof handleNotificationAction>[0];

const isButton = (response: Response | null): response is Response =>
  !!response &&
  !isPlainTap(response, Notifications?.DEFAULT_ACTION_IDENTIFIER ?? "");

/**
 * Carries out the buttons on the plugin's notifications: one pressed while the app runs,
 * and the one that opened it. A plain tap is left to the navigation.
 *
 * Only for the account the notification was sent to. One for another account is answered with
 * a message, and one pressed while nobody is signed in is forgotten: it would stay the last
 * response, and be carried out on whoever signs in next.
 *
 * Takes the query client rather than reading it from context: the root layout calls it
 * above its provider.
 */
export const useNotificationActions = (queryClient: QueryClient): void => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { t } = useTranslation();

  useEffect(() => {
    // Null on TV, which shows no notifications and so no buttons.
    const notifications = Notifications;
    if (!notifications) return;

    const carryOut = async (response: Response) => {
      // Forgotten at once, so a later start or a new run of this effect does not do it again.
      notifications.clearLastNotificationResponse();
      if (!api?.accessToken) return;
      if (isForAnotherAccount(response, user)) {
        toast.info(t("home.settings.notifications.actions.other_account"));
        return;
      }
      try {
        const outcome = await handleNotificationAction(response, api);
        if (!outcome) return;
        toast.success(
          t(
            outcome.done === "paused"
              ? "home.settings.notifications.actions.paused"
              : "home.settings.notifications.actions.muted",
          ),
        );
        // What the button changed, on the Notifications screen once it has read the rest. The
        // pause and the muted shows have routes of their own, so a switch on its way keeps
        // its change.
        queryClient.setQueryData<MyNotifications>(
          myNotificationsKey(api.basePath, user?.Id),
          (shown) =>
            shown && {
              ...shown,
              pause: outcome.mine.pause,
              mutedShows: outcome.mine.mutedShows,
            },
        );
      } catch {
        toast.error(t("home.settings.notifications.save_failed"));
      }
    };

    const opening = notifications.getLastNotificationResponse();
    if (isButton(opening)) void carryOut(opening);

    const subscription = notifications.addNotificationResponseReceivedListener(
      (response) => {
        if (isButton(response)) void carryOut(response);
      },
    );
    return () => subscription.remove();
  }, [api, queryClient, t, user]);
};
