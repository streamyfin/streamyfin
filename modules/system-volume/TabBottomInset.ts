import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { Platform, type ViewProps } from "react-native";

export type TabBottomInsetProps = ViewProps & {
  /** What the bar covers, from the bottom edge of the window. */
  inset: number;
};

/**
 * Raises the bottom safe area of the tab it is rendered in, which every list
 * of its pages takes its bottom margin from. iPad only, where the mini player
 * floats over the pages; null elsewhere and in a build without the module.
 */
export const TabBottomInset: ComponentType<TabBottomInsetProps> | null =
  (() => {
    if (Platform.OS !== "ios" || Platform.isTV || !Platform.isPad) return null;
    if (!requireOptionalNativeModule("TabBottomInset")) return null;
    return requireNativeView<TabBottomInsetProps>("TabBottomInset");
  })();
