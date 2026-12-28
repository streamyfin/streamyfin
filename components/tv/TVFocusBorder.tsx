import type React from "react";
import { StyleSheet, View } from "react-native";
import { Colors } from "@/constants/Colors";
import { scaleSize } from "@/utils/scaleSize";

/**
 * The white border of a focused card, drawn over its artwork. As the card's own
 * border it would inset the artwork, and without focus the card's background
 * would show through as a dark edge.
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
          borderRadius,
          // Core Animation draws the border only on a clipping view. React
          // Native's own drawing leaves a notch in each corner on tvOS.
          overflow: "hidden",
          borderWidth: scaleSize(2),
          borderColor: Colors.white,
        },
      ]}
    />
  ) : null;
