import { Platform } from "react-native";

/**
 * Whether this device has the output sheet: any phone or tablet, with Cast or without, as Jellyfin clients are listed
 * there too. A TV and a Mac have none.
 */
export const hasOutputSheet = (): boolean =>
  !Platform.isTV && !(Platform.OS === "ios" && Platform.isMacCatalyst);
