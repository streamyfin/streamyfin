import React from "react";
import { Animated, Pressable, View } from "react-native";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useTVModalOpener } from "@/hooks/useTVModalOpener";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

export interface TVFilterButtonProps {
  label: string;
  value: string;
  onPress: () => void;
  hasTVPreferredFocus?: boolean;
  disabled?: boolean;
  hasActiveFilter?: boolean;
}

export const TVFilterButton: React.FC<TVFilterButtonProps> = ({
  label,
  value,
  onPress,
  hasTVPreferredFocus = false,
  disabled = false,
  hasActiveFilter = false,
}) => {
  const opener = useTVModalOpener({ onPress, hasTVPreferredFocus });
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.04, duration: 120 });

  return (
    <Pressable
      key={opener.focusKey}
      ref={opener.ref}
      onPress={opener.onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={opener.hasTVPreferredFocus && !disabled}
      disabled={disabled}
      focusable={!disabled}
    >
      <Animated.View style={animatedStyle}>
        <View
          style={{
            backgroundColor: focused
              ? "#fff"
              : hasActiveFilter
                ? "rgba(255, 255, 255, 0.25)"
                : "rgba(255,255,255,0.1)",
            borderRadius: scaleSize(10),
            paddingVertical: scaleSize(10),
            paddingHorizontal: scaleSize(16),
            flexDirection: "row",
            alignItems: "center",
            gap: scaleSize(8),
            borderWidth: hasActiveFilter && !focused ? scaleSize(1) : 0,
            borderColor: "rgba(255, 255, 255, 0.4)",
          }}
        >
          {label ? (
            <Text
              style={{
                fontSize: typography.callout,
                color: focused ? "#444" : "#bbb",
              }}
            >
              {label}
            </Text>
          ) : null}
          <Text
            style={{
              fontSize: typography.callout,
              color: focused ? "#000" : "#FFFFFF",
              fontWeight: "500",
            }}
            numberOfLines={1}
          >
            {value}
          </Text>
        </View>
      </Animated.View>
    </Pressable>
  );
};
