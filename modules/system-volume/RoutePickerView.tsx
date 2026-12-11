import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { Platform, type ViewProps } from "react-native";

export type RoutePickerViewProps = ViewProps & {
  /** The AirPlay glyph while the audio plays here. */
  tintColor?: string;
  /** The glyph while an AirPlay route is in use. */
  activeTintColor?: string;
};

/**
 * The system AirPlay picker (`AVRoutePickerView`), looked up on an iPhone, an
 * iPad and the Mac: the Mac's players and the book player draw it; null on a
 * TV, on Android and in a build without the module.
 * A build with the module but not this view still gets a component: Expo only
 * warns then, so this script needs a binary built with the view.
 */
export const RoutePickerView: ComponentType<RoutePickerViewProps> | null =
  (() => {
    if (Platform.OS !== "ios" || Platform.isTV) return null;
    if (!requireOptionalNativeModule("SystemVolume")) return null;
    try {
      return requireNativeView<RoutePickerViewProps>("SystemVolume");
    } catch {
      return null;
    }
  })();
