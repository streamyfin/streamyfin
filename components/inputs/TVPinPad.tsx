import { Ionicons } from "@expo/vector-icons";
import React, { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";

interface TVPinPadProps {
  onDigitPress: (digit: string) => void;
  onBackspace: () => void;
  hasTVPreferredFocus?: boolean;
  disabled?: boolean;
  announceDisabled?: boolean;
  backspaceDisabled?: boolean;
}

const PinPadButton: React.FC<{
  value: string;
  onPress: () => void;
  hasTVPreferredFocus?: boolean;
  isBackspace?: boolean;
  disabled?: boolean;
  announceDisabled?: boolean;
}> = ({
  value,
  onPress,
  hasTVPreferredFocus,
  isBackspace,
  disabled,
  announceDisabled,
}) => {
  const typography = useScaledTVTypography();
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const animateTo = (toValue: number) =>
    Animated.timing(scale, {
      toValue,
      duration: 100,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();

  return (
    <Pressable
      onPress={() => {
        if (!disabled) onPress();
      }}
      onFocus={() => {
        setFocused(true);
        animateTo(1.1);
      }}
      onBlur={() => {
        setFocused(false);
        animateTo(1);
      }}
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityRole='button'
      // Android turns this annotation into View.setEnabled(false), losing focus.
      accessibilityState={
        announceDisabled && Platform.OS === "ios" ? { disabled } : undefined
      }
      accessibilityLabel={isBackspace ? t("common.delete") : undefined}
    >
      <Animated.View
        style={[
          styles.numberButton,
          {
            transform: [{ scale }],
            backgroundColor: focused ? Colors.white : Colors.white10,
            opacity: disabled ? 0.4 : 1,
          },
        ]}
      >
        {isBackspace ? (
          <Ionicons
            name='backspace-outline'
            size={28}
            color={focused ? Colors.black : Colors.foreground}
          />
        ) : (
          <Text
            style={[
              styles.numberText,
              {
                fontSize: typography.body,
                color: focused ? Colors.black : Colors.foreground,
              },
            ]}
          >
            {value}
          </Text>
        )}
      </Animated.View>
    </Pressable>
  );
};

export const TVPinPad: React.FC<TVPinPadProps> = ({
  onDigitPress,
  onBackspace,
  hasTVPreferredFocus,
  disabled = false,
  announceDisabled,
  backspaceDisabled = false,
}) => {
  const digitButton = (
    digit: string,
    preferredFocus = false,
  ): React.ReactElement => (
    <PinPadButton
      key={digit}
      value={digit}
      onPress={() => onDigitPress(digit)}
      hasTVPreferredFocus={preferredFocus}
      disabled={disabled}
      announceDisabled={announceDisabled}
    />
  );

  return (
    <View style={styles.numberPad}>
      <View style={styles.numberRow}>
        {digitButton("1", hasTVPreferredFocus)}
        {digitButton("2")}
        {digitButton("3")}
      </View>
      <View style={styles.numberRow}>
        {digitButton("4")}
        {digitButton("5")}
        {digitButton("6")}
      </View>
      <View style={styles.numberRow}>
        {digitButton("7")}
        {digitButton("8")}
        {digitButton("9")}
      </View>
      <View style={styles.numberRow}>
        <View style={styles.numberButtonPlaceholder} />
        {digitButton("0")}
        <PinPadButton
          value=''
          onPress={onBackspace}
          isBackspace
          disabled={disabled || backspaceDisabled}
          announceDisabled={announceDisabled}
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  numberPad: {
    gap: scaleSize(12),
  },
  numberRow: {
    flexDirection: "row",
    gap: scaleSize(12),
  },
  numberButton: {
    width: scaleSize(72),
    height: scaleSize(72),
    borderRadius: scaleSize(36),
    justifyContent: "center",
    alignItems: "center",
  },
  numberButtonPlaceholder: {
    width: scaleSize(72),
    height: scaleSize(72),
  },
  numberText: {
    fontWeight: "600",
  },
});
