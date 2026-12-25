import { useContext } from "react";
import { type ScaledSize, useWindowDimensions } from "react-native";
import { SafeAreaFrameContext } from "react-native-safe-area-context";

/**
 * The size a page lays itself out in: its tab's width, less than the window's
 * beside the player's panel, and the window's height. The window's own size
 * where no tab measures the page.
 */
export const usePageDimensions = (): ScaledSize => {
  const window = useWindowDimensions();
  // The context, not `useSafeAreaFrame()`, which throws without a provider.
  const frame = useContext(SafeAreaFrameContext);
  if (!frame) return window;
  // While the iPad turns, the window has its new size and the frame still the
  // old one: the narrower of the two never runs off the page.
  return { ...window, width: Math.min(frame.width, window.width) };
};
