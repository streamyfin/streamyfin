import { NativeModule, requireNativeModule } from "expo";

import { MpvPlayerModuleEvents } from "./MpvPlayer.types";

declare class MpvPlayerModule extends NativeModule<MpvPlayerModuleEvents> {
  hello(): string;
  setValueAsync(value: string): Promise<void>;
  /**
   * Whether this device has a hardware AV1 decoder: `VTIsHardwareDecodeSupported`
   * on iOS/tvOS, a hardware MediaCodec decoder for `video/av01` on Android.
   * Prefer `supportsAv1HardwareDecode` and `supportsAv1Transcode` from
   * `@/utils/profiles/codecSupport`, which handle the platform and
   * older-binary cases.
   */
  supportsAv1HardwareDecode(): boolean;
  /** iOS only: whether a menu drawn by the system is open. See `useOpenMenuHold`. */
  hasOpenMenu?(): Promise<boolean>;
  /** Android only, and missing from older binaries. See `utils/playbackLabels.ts`. */
  setPlaybackLabels?(labels: Record<string, string>): void;
}

// This call loads the native module object from the JSI.
export default requireNativeModule<MpvPlayerModule>("MpvPlayer");
