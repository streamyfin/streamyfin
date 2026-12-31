import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import {
  NOTIFICATION_CAPABILITIES,
  PUSH_DEVICE_PATH,
  PUSH_REGISTRATION_TIMEOUT_MS,
} from "@/constants/Notifications";
import {
  apiAtom,
  getServerUrlFromStorage,
  userAtom,
} from "@/providers/JellyfinProvider";
import {
  customHeadersVersionAtom,
  getJellyfinHeaders,
  hasHeaders,
} from "@/utils/customHeaders";
import { getOrSetDeviceId } from "@/utils/device";
import { writeErrorLog } from "@/utils/log";
import {
  inRegistrationOrder,
  pushRegistrationKey,
} from "@/utils/pushRegistration";

/**
 * Registers this device's push token with the plugin of the signed in server,
 * in `language`, the app's own. A null token means notifications are refused:
 * the plugin is asked to forget the device, or the server would keep sending
 * the push service what the phone no longer shows.
 */
export const usePushRegistration = (
  token: string | null | undefined,
  language: string,
): void => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  // Bumped by an edit of the custom headers, which changes no api.
  const headersVersion = useAtomValue(customHeadersVersionAtom);

  // The key the latest run asks for. A post whose turn comes once a newer run
  // asked for another is skipped, so after a burst of changes only the last
  // one goes out.
  const latest = useRef<string | null>(null);
  // The key on the plugin, or on its way there. Sent once per server, user,
  // token, language and poster address: the api and the user object change
  // identity on sign in, and without this the token went out twice within a
  // second.
  const sent = useRef<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies(headersVersion): registers again when the custom headers change
  useEffect(() => {
    if (Platform.isTV) return;

    // The server's primary address, which the app keeps when the api moves to the
    // LAN one on the home Wi-Fi: a notification is opened wherever the phone is,
    // and its poster is fetched from this address. Moving between the two posts
    // nothing new. Without an api there is no session to register with.
    const serverUrl = api ? getServerUrlFromStorage() : null;
    // The address goes through Expo, then Apple or Google, in the poster's link, so
    // it is sent only where a poster shows. iOS shows none: that takes a
    // notification service extension, which the app does not have. The system
    // fetches the poster with none of the app's headers, so a server behind a
    // gateway that asks for some answers it with a 403.
    const posterServerUrl =
      Platform.OS !== "ios" &&
      serverUrl &&
      !hasHeaders(getJellyfinHeaders(serverUrl))
        ? serverUrl
        : undefined;

    const key = pushRegistrationKey(
      serverUrl,
      user?.Id,
      token,
      language,
      posterServerUrl,
      NOTIFICATION_CAPABILITIES,
    );
    latest.current = key;
    if (!key || !api || !user?.Id || token === undefined) {
      // No session, which is what sign out looks like. Sign out deleted the
      // device, so forgetting what was sent lets the same sign in post again.
      sent.current = null;
      return;
    }

    const deviceId = getOrSetDeviceId();
    const registration = {
      token,
      deviceId,
      userId: user.Id,
      // What the plugin writes this device's notifications in, and the address
      // it fetches the poster in them from.
      language,
      serverUrl: posterServerUrl,
      // Which of our channels and buttons it shows, so the plugin adds no field it
      // would hide the message for.
      capabilities: NOTIFICATION_CAPABILITIES,
    };

    // Each write waits for the one before it to land: two in flight could land
    // the wrong way round, leaving the plugin with the older registration while
    // the app took the newer one as sent.
    void inRegistrationOrder(async () => {
      if (latest.current !== key || sent.current === key) return;
      sent.current = key;
      try {
        if (token === null) {
          await api.pluginDelete(`${PUSH_DEVICE_PATH}/${deviceId}`, {
            timeout: PUSH_REGISTRATION_TIMEOUT_MS,
          });
        } else {
          await api.pluginPost(PUSH_DEVICE_PATH, registration, {
            timeout: PUSH_REGISTRATION_TIMEOUT_MS,
          });
        }
      } catch {
        // Forgotten, so the next run sends it again. No retry on its own, as before.
        sent.current = null;
        writeErrorLog(
          token === null
            ? "Failed to delete expo push token for device"
            : "Failed to push expo push token to plugin",
        );
      }
    });
  }, [api, token, user, language, headersVersion]);
};
