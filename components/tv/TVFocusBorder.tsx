import type React from "react";
import { PixelRatio, Platform, StyleSheet, View } from "react-native";
import { scaleSize } from "@/utils/scaleSize";

const focusBorderWidth = scaleSize(2);
const focusBorderOutset = focusBorderWidth / 2;
// Android's React Native OutlineDrawable insets the path by 0.8 physical pixels.
const androidOutlineGap = 0.8 / PixelRatio.get();

/**
 * Draw outside the artwork's clipping view so the white stroke overlaps its
 * rounded edge and covers any artwork pixels at the edge.
 */
export const TVFocusBorder: React.FC<{
  focused: boolean;
  /** The card's own radius. */
  borderRadius: number;
}> = ({ focused, borderRadius }) =>
  focused ? (
    <View
      pointerEvents='none'
      style={[
        StyleSheet.absoluteFill,
        {
          top: -focusBorderOutset,
          right: -focusBorderOutset,
          bottom: -focusBorderOutset,
          left: -focusBorderOutset,
        },
        Platform.OS === "android"
          ? {
              borderRadius:
                borderRadius + focusBorderOutset - androidOutlineGap,
              outlineWidth: focusBorderWidth,
              outlineOffset: androidOutlineGap - focusBorderWidth,
              outlineColor: "#FFFFFF",
            }
          : {
              borderRadius: borderRadius + focusBorderOutset,
              // Core Animation draws the border only on a clipping view.
              // React Native's drawing leaves a notch in each corner on tvOS.
              overflow: "hidden",
              borderWidth: focusBorderWidth,
              borderColor: "#FFFFFF",
            },
      ]}
    />
  ) : null;
