import type * as NotificationsType from "expo-notifications";
import { Platform } from "react-native";

// Left out of TV builds (react-native.config.js), where loading it fails as
// the app starts. Required lazily so the module never evaluates there.
export const Notifications = Platform.isTV
  ? null
  : (require("expo-notifications") as typeof NotificationsType);
