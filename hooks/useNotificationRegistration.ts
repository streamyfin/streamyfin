import * as Device from "expo-device";
import type { EventSubscription } from "expo-modules-core";
import type {
  Notification,
  NotificationResponse,
} from "expo-notifications/build/Notifications.types";
import type {
  DevicePushToken,
  ExpoPushToken,
} from "expo-notifications/build/Tokens.types";
import { t } from "i18next";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import {
  DOWNLOAD_NOTIFICATION_CHANNEL,
  EXPO_PROJECT_ID,
  NOTIFICATION_PERMISSIONS,
  PERMISSION_ASKED_KEY,
} from "@/constants/Notifications";
import useRouter from "@/hooks/useAppRouter";
import { userAtom } from "@/providers/JellyfinProvider";
import {
  registerBackgroundFetchAsyncSessions,
  unregisterBackgroundFetchAsyncSessions,
} from "@/utils/background-tasks";
import { writeErrorLog, writeInfoLog, writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { offerSettingsLinkOnce } from "@/utils/notificationPermissions";
import { isPlainTap, notificationRoute } from "@/utils/notificationRoute";
import { Notifications } from "@/utils/notifications";
import { onAppForeground } from "@/utils/onAppForeground";

/**
 * Asks for notifications once per install, and says whether they are allowed:
 * null when that cannot be read, which is not a refusal.
 */
const checkAndRequestPermissions = async (
  Notifications: any,
): Promise<boolean | null> => {
  try {
    const hasAskedBefore = storage.getString(PERMISSION_ASKED_KEY);
    let granted = false;
    if (hasAskedBefore !== "true") {
      const { status } = await Notifications.requestPermissionsAsync(
        NOTIFICATION_PERMISSIONS,
      );
      granted = status === "granted";
      if (granted) {
        writeToLog("INFO", "Notification permissions granted.");
        console.log("Notification permissions granted.");
      } else {
        writeToLog("ERROR", "Notification permissions denied.");
        console.log("Notification permissions denied.");
      }
      storage.set(PERMISSION_ASKED_KEY, "true");
    } else {
      // Already asked before, check current status
      const { status } = await Notifications.getPermissionsAsync();
      granted = status === "granted";
      if (granted && Platform.OS === "ios") {
        await offerSettingsLinkOnce(Notifications, storage);
      }
      if (!granted) {
        writeToLog(
          "ERROR",
          "Notification permissions denied (already asked before).",
        );
        console.log("Notification permissions denied (already asked before).");
      }
    }
    return granted;
  } catch (error) {
    writeToLog(
      "ERROR",
      "Error checking/requesting notification permissions:",
      error,
    );
    console.error("Error checking/requesting notification permissions:", error);
    return null;
  }
};

/**
 * Listens for notifications from mount on, and registers this device for them.
 * Returns the Expo push token once it is known, and null when notifications are
 * refused: the server then has to forget the one it was given.
 *
 * The listeners are registered once on mount and never re-added: a response
 * must never be missed. The registration runs in the effect, not after the
 * first paint: React Native's `InteractionManager` runs its task through
 * `setImmediate`, which is a microtask, so deferring through it changes
 * nothing. It re-runs for a different user or a changed admin flag only, not
 * for each new `user` object: `userAtom` takes a new object with the same Id
 * twice per launch, and when the app comes back from the system settings with
 * another answer. The push token is fetched once per mount of the hook, not per
 * process, and again once notifications are allowed again. A failed fetch is
 * retried only when the registration runs again.
 */
export const useNotificationRegistration = (): string | null | undefined => {
  const user = useAtomValue(userAtom);
  const userId = user?.Id;
  const isAdministrator = !!user?.Policy?.IsAdministrator;

  const router = useRouter();
  // The response listener outlives any one router.
  const latestRouter = useRef(router);
  latestRouter.current = router;

  const [expoPushToken, setExpoPushToken] = useState<string | null>();
  const tokenFetch = useRef<"idle" | "pending" | "done">("idle");
  // The last answer read: undefined until there is one, null when it could not
  // be read.
  const allowed = useRef<boolean | null | undefined>(undefined);
  const tokenRequest = useRef(0);
  // A newer registration run supersedes one still awaiting: only the latest
  // may register or unregister the sessions task.
  const registrationRunRef = useRef(0);

  useEffect(() => {
    if (Platform.isTV || !Notifications) return;
    const notifications = Notifications;

    const received: EventSubscription =
      notifications.addNotificationReceivedListener(
        (notification: Notification) => {
          // Log only the title — serializing the whole notification touches
          // the deprecated dataString getter (deprecation warning) and dumps
          // noisy payloads into the console.
          console.log(
            "Notification received while app running:",
            notification.request.content.title,
          );
        },
      );

    const response: EventSubscription =
      notifications.addNotificationResponseReceivedListener(
        (response: NotificationResponse) => {
          // A button is carried out by useNotificationActions, and opens nothing.
          if (!isPlainTap(response, notifications.DEFAULT_ACTION_IDENTIFIER)) {
            return;
          }
          // Currently the notifications supported by the plugin will send data for deep links.
          const { data } = response.notification.request.content;
          // The message goes out with crash reports, the data stays here: the
          // title and the route are whatever the sender wrote.
          writeInfoLog("Notification opened", data);

          const url = notificationRoute(data);

          writeInfoLog("Notification attempting to redirect", { url });
          if (url) {
            latestRouter.current.push(url as never);
          }
        },
      );

    // The device push token can roll while the app runs, and the Expo token
    // built from the old one stops delivering. Only a roll: the native side
    // also emits the token the registration below asked for, and Android hands
    // over a new FCM token whatever the permission says, so the listener
    // refreshes nothing until the registration got a token.
    const pushToken: EventSubscription = notifications.addPushTokenListener(
      (devicePushToken: DevicePushToken) => {
        if (tokenFetch.current !== "done") return;
        const request = ++tokenRequest.current;
        notifications
          .getExpoPushTokenAsync({
            projectId: EXPO_PROJECT_ID,
            devicePushToken,
          })
          .then((token: ExpoPushToken) => {
            if (request !== tokenRequest.current) return;
            tokenFetch.current = "done";
            setExpoPushToken(token.data);
          })
          .catch((reason: any) => {
            writeErrorLog("Failed to refresh Expo push token", reason);
          });
      },
    );

    return () => {
      received?.remove();
      response?.remove();
      pushToken?.remove();
    };
  }, []);

  useEffect(() => {
    if (Platform.isTV || !Notifications) return;
    const notifications = Notifications;

    const registerNotifications = async (foregroundAnswer?: boolean) => {
      const run = ++registrationRunRef.current;
      // The task survives an admin signing out or switching to a non-admin
      // account, and would keep polling sessions under the wrong one. Before
      // the permission check: a revoked permission must not keep it running.
      if (!isAdministrator) {
        void unregisterBackgroundFetchAsyncSessions().then((unregistered) => {
          if (!unregistered) {
            console.warn("Failed to unregister the sessions background task");
          }
        });
      }
      if (foregroundAnswer === undefined && Platform.OS === "android") {
        await notifications.setNotificationChannelAsync("default", {
          name: "default",
          importance: notifications.AndroidImportance.DEFAULT,
        });

        // Create dedicated channel for download notifications
        await notifications.setNotificationChannelAsync(
          DOWNLOAD_NOTIFICATION_CHANNEL,
          {
            name: t("home.downloads.downloads_title"),
            importance: notifications.AndroidImportance.DEFAULT,
            vibrationPattern: [0, 250, 250, 250],
            lightColor: "#FF231F7C",
          },
        );
      }

      const granted =
        foregroundAnswer ?? (await checkAndRequestPermissions(notifications));
      // A newer run started while the permission check was out: it owns the
      // answer and whatever comes next.
      if (run !== registrationRunRef.current) return;
      // One that cannot be read leaves the last answer as it was.
      allowed.current = granted ?? allowed.current ?? null;
      if (!granted) {
        if (granted === false) {
          tokenRequest.current++;
          tokenFetch.current = "idle";
          setExpoPushToken(null);
        }
        // The task only sets the app badge, which shows nothing without the
        // permission, and it would keep polling sessions in the background.
        if (isAdministrator) {
          void unregisterBackgroundFetchAsyncSessions();
        }
        console.log(
          "Notification permissions not granted, skipping background fetch and push token registration.",
        );
        return;
      }

      if (foregroundAnswer && Platform.OS === "ios") {
        await offerSettingsLinkOnce(notifications, storage);
        if (run !== registrationRunRef.current) return;
      }

      if (isAdministrator) {
        await registerBackgroundFetchAsyncSessions();
        if (run !== registrationRunRef.current) return;
      }

      // only create push token for real devices (pointless for emulators)
      if (Device.isDevice && tokenFetch.current === "idle") {
        const request = ++tokenRequest.current;
        tokenFetch.current = "pending";
        notifications
          .getExpoPushTokenAsync({
            projectId: EXPO_PROJECT_ID,
          })
          .then((token: ExpoPushToken) => {
            if (request !== tokenRequest.current) return;
            if (token) {
              console.log("Expo push token obtained");
              tokenFetch.current = "done";
              setExpoPushToken(token.data);
            } else {
              tokenFetch.current = "idle";
            }
          })
          .catch((reason: any) => {
            if (request !== tokenRequest.current) return;
            tokenFetch.current = "idle";
            console.error("Failed to get push token:", reason);
            writeErrorLog("Failed to get Expo push token", reason);
          });
      }
    };

    void registerNotifications();
    let foregroundRead = 0;
    const stopForeground = onAppForeground(() => {
      // Still being asked, and the prompt itself brings the app back.
      if (allowed.current === undefined) return;
      const read = ++foregroundRead;
      notifications
        .getPermissionsAsync()
        .then(({ status }) => {
          const granted = status === "granted";
          if (read === foregroundRead && granted !== allowed.current) {
            void registerNotifications(granted);
          }
        })
        .catch(() => {});
    });
    return () => {
      foregroundRead++;
      stopForeground();
    };
  }, [userId, isAdministrator]);

  return expoPushToken;
};
