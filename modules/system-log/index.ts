import { Platform, requireNativeModule } from "expo-modules-core";

type SystemLogNativeModule = {
  write(level: string, message: string): void;
};

// Loaded on iOS/tvOS and Android/Android TV only. Wrapped so an unlinked module
// (an older build) degrades to "no system log" instead of taking the bundle down.
const SystemLogModule: SystemLogNativeModule | null = (() => {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return null;
  try {
    return requireNativeModule<SystemLogNativeModule>("SystemLog");
  } catch {
    return null;
  }
})();

/**
 * Writes one line to the operating system's log: unified logging on iOS and
 * tvOS, logcat on Android. `level` is INFO, WARN, ERROR or DEBUG. Does
 * nothing where the native module is missing.
 */
export const write = (level: string, message: string): void => {
  SystemLogModule?.write(level, message);
};
