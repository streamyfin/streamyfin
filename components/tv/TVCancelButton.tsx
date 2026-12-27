import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Animated, Pressable } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "./hooks/useTVFocusAnimation";

export interface TVCancelButtonProps {
  onPress: () => void;
  label?: string;
  disabled?: boolean;
}

export const TVCancelButton: React.FC<TVCancelButtonProps> = ({
  onPress,
  label = "Cancel",
  disabled = false,
}) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.05, duration: 120 });

  return (
    <Pressable
      onPress={onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      disabled={disabled}
      focusable={!disabled}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: focused ? Colors.white : Colors.white20,
            paddingHorizontal: scaleSize(20),
            paddingVertical: scaleSize(12),
            borderRadius: scaleSize(10),
            flexDirection: "row",
            alignItems: "center",
            gap: scaleSize(8),
          },
        ]}
      >
        <Ionicons
          name='close'
          size={scaleSize(20)}
          color={focused ? Colors.black : Colors.foregroundSoft}
        />
        <Text
          style={{
            fontSize: typography.callout,
            color: focused ? Colors.black : Colors.foregroundSoft,
            fontWeight: "500",
          }}
        >
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
};
