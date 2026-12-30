import React, { useRef, useState } from "react";
import {
  Animated,
  Easing,
  Keyboard,
  Platform,
  Pressable,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  type ViewInstance,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";

interface TVInputProps extends TextInputProps {
  label?: string;
  hasTVPreferredFocus?: boolean;
  disabled?: boolean;
}

export const TVInput: React.FC<TVInputProps> = ({
  label,
  placeholder,
  hasTVPreferredFocus,
  disabled = false,
  style,
  testID,
  ...props
}) => {
  const typography = useScaledTVTypography();
  const [isFocused, setIsFocused] = useState(false);
  const fieldRef = useRef<ViewInstance>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const scale = useRef(new Animated.Value(1)).current;

  const animateFocus = (focused: boolean) => {
    Animated.timing(scale, {
      toValue: focused ? 1.02 : 1,
      duration: 200,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
  };

  const handleFocus = () => {
    setIsFocused(true);
    animateFocus(true);
  };

  const handleBlur = () => {
    setIsFocused(false);
    animateFocus(false);
  };

  const displayPlaceholder = placeholder || label;

  return (
    // Two testIDs: the remote's focus lands on the Pressable or on the field.
    <Pressable
      ref={fieldRef}
      testID={testID}
      onPress={() => inputRef.current?.focus()}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus && !disabled}
      disabled={disabled}
      focusable={!disabled}
    >
      <Animated.View
        style={{
          transform: [{ scale }],
          borderRadius: scaleSize(12),
          backgroundColor: isFocused ? Colors.white20 : Colors.white10,
          borderWidth: 2,
          borderColor: isFocused ? Colors.white : "transparent",
        }}
      >
        <TextInput
          ref={inputRef}
          testID={testID ? `${testID}-input` : undefined}
          placeholder={displayPlaceholder}
          placeholderTextColor={Colors.foregroundDisabled}
          allowFontScaling={false}
          style={[
            {
              // A floor, not a fixed height: Android pads a TextInput inside
              // its height, which cut the top off the larger text sizes.
              minHeight: scaleSize(64),
              fontSize: typography.heading,
              color: Colors.foreground,
              paddingHorizontal: scaleSize(20),
            },
            style,
          ]}
          onFocus={handleFocus}
          onBlur={handleBlur}
          // Android gives the focus of a field that lets go to the first one
          // in sight, so this field takes it before the keyboard closes.
          {...(Platform.OS === "android" && {
            submitBehavior: "submit",
            onSubmitEditing: () => {
              requestTVFocus(fieldRef.current);
              Keyboard.dismiss();
            },
          })}
          {...props}
        />
      </Animated.View>
    </Pressable>
  );
};
