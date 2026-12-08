import { Platform } from "react-native";

/**
 * The libmpv video output driver (`gpu-next` vs `gpu`) is only configurable on
 * Android; Apple TV (tvOS) always uses `vo=avfoundation`.
 */
export function shouldShowMpvVoDriverSetting(isMpv: boolean): boolean {
  return Platform.OS === "android" && isMpv;
}
