/**
 * The libmpv video output driver (`gpu-next` vs `gpu`) is only configurable on
 * Android; Apple TV (tvOS) always uses `vo=avfoundation`.
 */
export function shouldShowMpvVoDriverSetting(
  platformOS: string,
  isMpv: boolean,
): boolean {
  return platformOS === "android" && isMpv;
}
