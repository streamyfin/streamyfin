import { useEffect } from "react";
import { Platform } from "react-native";
import { setAppBadge } from "@/utils/appBadge";
import { onAppForeground } from "@/utils/onAppForeground";

/**
 * Takes the number off the app icon whenever the app is opened.
 *
 * Only the sessions task writes it, in the background, and iOS decides when
 * that runs. A number left by its last run stayed on the icon after the
 * streams had ended, and for good once the task was gone: after signing out,
 * or with an account that is no admin.
 *
 * On iOS alone. Android has no call for it but one that dismisses every
 * notification of the app.
 */
export const useAppBadgeReset = () => {
  useEffect(() => {
    if (Platform.OS !== "ios") return;

    const reset = () => {
      setAppBadge(0).catch((error) => {
        console.warn("Failed to reset the app badge:", error);
      });
    };

    reset();
    return onAppForeground(reset);
  }, []);
};
