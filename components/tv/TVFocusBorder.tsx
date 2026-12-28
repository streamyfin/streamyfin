import type React from "react";
import { PixelRatio, Platform, View } from "react-native";
import { scaleSize } from "@/utils/scaleSize";

const focusBorderWidth = scaleSize(2);
const focusBorderOutset = focusBorderWidth / 2;
// Android's React Native OutlineDrawable insets the path by 0.8 physical pixels.
const androidOutlineGap = 0.8 / PixelRatio.get();

/**
 * Draw outside the artwork's clipping view so the white stroke overlaps its
 * rounded edge and covers any artwork pixels at the edge.
 */
export const TVFocusBorder: React.FC<{ borderRadius: number }> = ({
  borderRadius,
}) => {
  const outerRadius = borderRadius + focusBorderOutset;
  return (
    <View
      pointerEvents='none'
      style={[
        {
          position: "absolute",
          top: -focusBorderOutset,
          right: -focusBorderOutset,
          bottom: -focusBorderOutset,
          left: -focusBorderOutset,
        },
        Platform.OS === "android"
          ? {
              borderRadius: outerRadius - androidOutlineGap,
              outlineWidth: focusBorderWidth,
              outlineOffset: androidOutlineGap - focusBorderWidth,
              outlineColor: "#FFFFFF",
            }
          : {
              borderRadius: outerRadius,
              // Core Animation draws the border only on a clipping view.
              // React Native's drawing leaves a notch in each corner on tvOS.
              overflow: "hidden",
              borderWidth: focusBorderWidth,
              borderColor: "#FFFFFF",
            },
      ]}
    />
  );
};
