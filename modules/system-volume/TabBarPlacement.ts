import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { Platform, type ViewProps } from "react-native";

export type TabBarPlacementProps = ViewProps & {
  /** What the tab bar leaves free at its right, 0 for all of its width. */
  reserve: number;
  /** Whether a label of the capsule lacks room, told when it changes. */
  onLabelsFit?: (event: { nativeEvent: { cut: boolean } }) => void;
};

/**
 * Keeps the tabs at the bottom of an iPad, where iPadOS 18 and later put them
 * at the top. Rendered in each tab, it finds the tab bar it is under. Null off
 * an iPad, on a Mac and in a build without the module.
 */
export const TabBarPlacement: ComponentType<TabBarPlacementProps> | null =
  (() => {
    if (Platform.OS !== "ios" || Platform.isTV || !Platform.isPad) return null;
    const native = requireOptionalNativeModule<{ onMac: boolean }>(
      "TabBarPlacement",
    );
    if (!native || native.onMac) return null;
    return requireNativeView<TabBarPlacementProps>("TabBarPlacement");
  })();
