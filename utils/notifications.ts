import type * as NotificationsType from "expo-notifications";
import { Platform } from "react-native";

// Excluded from TV builds via plugins/withTVAutolinking.ts; loading it there
// fails at startup. Required lazily so the module never evaluates on TV.
export const Notifications = Platform.isTV
  ? null
  : (require("expo-notifications") as typeof NotificationsType);
