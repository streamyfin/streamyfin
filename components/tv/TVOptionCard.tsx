import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Animated, Pressable, View, type ViewInstance } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

export interface TVOptionCardProps {
  label: string;
  sublabel?: string;
  selected: boolean;
  hasTVPreferredFocus?: boolean;
  /** False keeps the focus off this card. */
  focusable?: boolean;
  onPress: () => void;
  onFocus?: () => void;
  width?: number;
  height?: number;
}

export const TVOptionCard = React.forwardRef<ViewInstance, TVOptionCardProps>(
  (
    {
      label,
      sublabel,
      selected,
      hasTVPreferredFocus = false,
      focusable,
      onPress,
      onFocus,
      width = 160,
      height = 75,
    },
    ref,
  ) => {
    const typography = useScaledTVTypography();
    const { focused, handleFocus, handleBlur, animatedStyle } =
      useTVFocusAnimation({ scaleAmount: 1.05, onFocus });

    return (
      <Pressable
        ref={ref}
        onPress={onPress}
        onFocus={handleFocus}
        onBlur={handleBlur}
        hasTVPreferredFocus={hasTVPreferredFocus}
        focusable={focusable}
      >
        <Animated.View
          style={[
            animatedStyle,
            {
              width,
              height,
              backgroundColor: focused
                ? Colors.white
                : selected
                  ? "rgba(255,255,255,0.15)"
                  : "rgba(255,255,255,0.08)",
              borderRadius: scaleSize(14),
              borderWidth: focused ? 0 : selected ? scaleSize(2) : 0,
              borderColor: Colors.white60,
              justifyContent: "center",
              alignItems: "center",
              paddingHorizontal: scaleSize(12),
            },
          ]}
        >
          {/* Selected + unfocused: label and checkmark form a centered group.
              The left padding offsets the checkmark's width so the label stays
              optically centered. Without a checkmark, no offset → label centered. */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              // Offset checkmark width only when it's shown, else label sits right.
              paddingLeft: selected && !focused ? scaleSize(10) : 0,
            }}
          >
            <Text
              style={{
                fontSize: typography.callout,
                color: focused ? Colors.black : Colors.foreground,
                fontWeight: focused || selected ? "600" : "400",
                textAlign: "center",
                flexShrink: 1,
              }}
              numberOfLines={4}
            >
              {label}
            </Text>
            {selected && !focused && (
              <Ionicons
                name='checkmark'
                size={scaleSize(26)}
                color={Colors.white80}
                style={{ marginLeft: scaleSize(8), flexShrink: 0 }}
              />
            )}
          </View>
          {sublabel && (
            <Text
              style={{
                fontSize: typography.callout,
                color: focused ? Colors.black60 : Colors.white50,
                textAlign: "center",
                marginTop: scaleSize(2),
              }}
              numberOfLines={1}
            >
              {sublabel}
            </Text>
          )}
        </Animated.View>
      </Pressable>
    );
  },
);
