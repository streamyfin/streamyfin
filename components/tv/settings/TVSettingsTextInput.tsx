import React, { useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Pressable,
  TextInput,
  type TextInputInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "../hooks/useTVFocusAnimation";

export interface TVSettingsTextInputProps {
  label: string;
  value: string;
  placeholder?: string;
  /** What is wrong with the text, said under it. */
  problem?: string;
  onChangeText: (text: string) => void;
  onBlur?: () => void;
  secureTextEntry?: boolean;
  disabled?: boolean;
  /** Locked by the Streamyfin plugin; dims the row and says so. */
  disabledByAdmin?: boolean;
}

export const TVSettingsTextInput: React.FC<TVSettingsTextInputProps> = ({
  label,
  value,
  placeholder,
  problem,
  onChangeText,
  onBlur,
  secureTextEntry,
  disabled,
  disabledByAdmin,
}) => {
  const { t } = useTranslation();
  const isDisabled = disabled || disabledByAdmin;
  const typography = useScaledTVTypography();
  const inputRef = useRef<TextInputInstance>(null);
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.02 });

  const handleInputBlur = () => {
    handleBlur();
    onBlur?.();
  };

  return (
    <Pressable
      onPress={() => inputRef.current?.focus()}
      onFocus={handleFocus}
      onBlur={handleInputBlur}
      disabled={isDisabled}
      focusable={!isDisabled}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: focused ? Colors.white20 : Colors.white05,
            borderRadius: scaleSize(12),
            paddingVertical: scaleSize(16),
            paddingHorizontal: scaleSize(24),
            marginBottom: scaleSize(8),
            opacity: isDisabled ? 0.4 : 1,
          },
        ]}
      >
        <Text
          style={{
            fontSize: typography.callout,
            color: Colors.foregroundMuted,
            marginBottom: scaleSize(8),
          }}
        >
          {label}
        </Text>
        {disabledByAdmin && (
          <Text
            style={{
              fontSize: typography.callout,
              color: Colors.dangerLight,
              marginBottom: scaleSize(8),
            }}
          >
            {t("home.settings.disabled_by_admin")}
          </Text>
        )}
        <TextInput
          ref={inputRef}
          value={value}
          placeholder={placeholder}
          placeholderTextColor={Colors.foregroundMuted}
          onChangeText={onChangeText}
          onBlur={handleInputBlur}
          secureTextEntry={secureTextEntry}
          autoCapitalize='none'
          autoCorrect={false}
          style={{
            fontSize: typography.body,
            color: Colors.foreground,
            backgroundColor: Colors.surfaceRaised,
            borderRadius: scaleSize(8),
            paddingVertical: scaleSize(12),
            paddingHorizontal: scaleSize(16),
            borderWidth: focused ? scaleSize(2) : scaleSize(1),
            borderColor: focused ? Colors.white : Colors.white20,
          }}
        />
        {problem ? (
          <Text
            accessibilityLiveRegion='polite'
            style={{
              fontSize: typography.callout,
              color: Colors.dangerLight,
              marginTop: scaleSize(8),
            }}
          >
            {problem}
          </Text>
        ) : null}
      </Animated.View>
    </Pressable>
  );
};
