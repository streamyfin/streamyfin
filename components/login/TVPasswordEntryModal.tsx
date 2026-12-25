import { Ionicons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  TVFocusGuideView,
  View,
} from "react-native";
import { Text } from "@/components/common/Text";
import { useTVFocusAnimation } from "@/components/tv";
import { tvSheetBacking } from "@/components/tv/tvSheetBacking";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useAndroidKeyboardHeight } from "@/hooks/useAndroidKeyboardHeight";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { scaleSize } from "@/utils/scaleSize";
import { createSubmission } from "@/utils/submission";

interface TVPasswordEntryModalProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (password: string) => Promise<void>;
  username: string;
  /** Lies over a sheet at the same edge, which already dims the page. */
  over?: boolean;
}

// TV Submit Button
const TVSubmitButton: React.FC<{
  onPress: () => void;
  label: string;
  loading?: boolean;
  disabled?: boolean;
}> = ({ onPress, label, loading = false, disabled = false }) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.05, duration: 120 });

  const isDisabled = disabled || loading;

  return (
    <Pressable
      onPress={onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      disabled={isDisabled}
      focusable={!isDisabled}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: focused
              ? Colors.white
              : isDisabled
                ? Colors.surfaceHigh
                : Colors.white20,
            paddingHorizontal: scaleSize(24),
            paddingVertical: scaleSize(14),
            borderRadius: scaleSize(10),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: scaleSize(8),
            minWidth: scaleSize(120),
            opacity: isDisabled ? 0.5 : 1,
          },
        ]}
      >
        {loading ? (
          <ActivityIndicator
            size='small'
            color={focused ? Colors.black : Colors.foreground}
          />
        ) : (
          <>
            <Ionicons
              name='log-in-outline'
              size={scaleSize(20)}
              color={focused ? Colors.black : Colors.foreground}
            />
            <Text
              style={{
                fontSize: typography.callout,
                color: focused ? Colors.black : Colors.foreground,
                fontWeight: "600",
              }}
            >
              {label}
            </Text>
          </>
        )}
      </Animated.View>
    </Pressable>
  );
};

// TV Focusable Password Input
const TVPasswordInput: React.FC<{
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  onSubmitEditing: () => void;
  hasTVPreferredFocus?: boolean;
}> = ({
  value,
  onChangeText,
  placeholder,
  onSubmitEditing,
  hasTVPreferredFocus,
}) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.02, duration: 120 });
  const inputRef = useRef<TextInputInstance>(null);
  const keyboardOpened = useRef(false);

  return (
    <Pressable
      onPress={() => inputRef.current?.focus()}
      onFocus={() => {
        handleFocus();
        // Apple TV hands the focus back once Menu closes its keyboard: opening
        // it again would leave no way out of this step.
        if (Platform.OS === "ios" && keyboardOpened.current) return;
        keyboardOpened.current = true;
        inputRef.current?.focus();
      }}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: Colors.surfaceRaised,
            borderRadius: scaleSize(12),
            borderWidth: scaleSize(2),
            borderColor: focused ? Colors.white : Colors.outline,
            paddingHorizontal: scaleSize(16),
            paddingVertical: scaleSize(14),
          },
        ]}
      >
        <TextInput
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={Colors.foregroundDisabled}
          secureTextEntry
          autoCapitalize='none'
          autoCorrect={false}
          style={{
            color: Colors.foreground,
            fontSize: typography.callout,
          }}
          onSubmitEditing={onSubmitEditing}
          returnKeyType='done'
        />
      </Animated.View>
    </Pressable>
  );
};

export const TVPasswordEntryModal: React.FC<TVPasswordEntryModalProps> = ({
  visible,
  onClose,
  onSubmit,
  username,
  over = false,
}) => {
  const typography = useScaledTVTypography();
  const keyboardHeight = useAndroidKeyboardHeight();
  const { t } = useTranslation();
  const [isReady, setIsReady] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const submission = useRef(createSubmission()).current;

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const sheetTranslateY = useRef(new Animated.Value(200)).current;

  useEffect(() => {
    if (visible) {
      // Reset state when opening
      setPassword("");
      setError(null);
      setIsLoading(false);

      overlayOpacity.setValue(0);
      sheetTranslateY.setValue(200);

      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 1,
          duration: 250,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(sheetTranslateY, {
          toValue: 0,
          duration: 300,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    }
  }, [visible, overlayOpacity, sheetTranslateY]);

  useEffect(() => {
    if (visible) {
      const timer = setTimeout(() => setIsReady(true), 100);
      return () => clearTimeout(timer);
    }
    setIsReady(false);
  }, [visible]);

  // Close the modal on the TV remote back/menu button while it is open.
  useTVBackPress(() => {
    if (!visible) return false;
    onClose();
    return true;
  }, [visible, onClose]);

  const handleSubmit = async () => {
    if (isLoading) return;
    if (!password) {
      setError(t("password.enter_password"));
      return;
    }

    // Two submits can land in one batch before isLoading reaches the input.
    if (!submission.start()) return;
    setIsLoading(true);
    setError(null);

    try {
      await onSubmit(password);
      setPassword("");
    } catch {
      setError(t("password.invalid_password"));
    } finally {
      submission.finish();
      setIsLoading(false);
    }
  };

  if (!visible) return null;

  return (
    <Animated.View
      style={[
        styles.overlay,
        !over && styles.backdrop,
        { opacity: overlayOpacity },
      ]}
    >
      <View
        style={[styles.keyboardAvoidingView, { paddingBottom: keyboardHeight }]}
        testID='tv-password-keyboard-avoidance'
      >
        <Animated.View
          style={[
            styles.sheetContainer,
            { transform: [{ translateY: sheetTranslateY }] },
          ]}
        >
          <BlurView intensity={80} tint='dark' style={styles.blurContainer}>
            <TVFocusGuideView
              autoFocus
              trapFocusUp
              trapFocusDown
              trapFocusLeft
              trapFocusRight
              testID='tv-password-panel'
              style={[styles.content, tvSheetBacking(over)]}
            >
              {/* Header */}
              <View style={styles.header}>
                <Text style={[styles.title, { fontSize: typography.body }]}>
                  {t("password.enter_password")}
                </Text>
                <Text
                  style={[styles.subtitle, { fontSize: typography.callout }]}
                >
                  {t("password.enter_password_for", { username })}
                </Text>
              </View>

              {/* Password Input */}
              <View style={styles.inputContainer}>
                <Text
                  style={[styles.inputLabel, { fontSize: typography.callout }]}
                >
                  {t("login.password_placeholder")}
                </Text>
                <TVPasswordInput
                  value={password}
                  onChangeText={(text) => {
                    setPassword(text);
                    setError(null);
                  }}
                  placeholder={t("login.password_placeholder")}
                  onSubmitEditing={handleSubmit}
                  hasTVPreferredFocus={isReady}
                />
                {error && (
                  <Text
                    style={[styles.errorText, { fontSize: typography.callout }]}
                  >
                    {error}
                  </Text>
                )}
              </View>

              {/* Submit Button */}
              <View style={styles.buttonContainer}>
                <TVSubmitButton
                  onPress={handleSubmit}
                  label={t("login.login_button")}
                  loading={isLoading}
                  disabled={!password}
                />
              </View>
            </TVFocusGuideView>
          </BlurView>
        </Animated.View>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-end",
    zIndex: 1000,
  },
  backdrop: { backgroundColor: Colors.black50 },
  keyboardAvoidingView: {
    flex: 1,
    justifyContent: "flex-end",
  },
  sheetContainer: {
    width: "100%",
  },
  blurContainer: {
    borderTopLeftRadius: scaleSize(24),
    borderTopRightRadius: scaleSize(24),
    overflow: "hidden",
  },
  content: {
    paddingTop: scaleSize(24),
    paddingBottom: scaleSize(50),
    overflow: "visible",
  },
  header: {
    paddingHorizontal: scaleSize(48),
    marginBottom: scaleSize(24),
  },
  title: {
    fontWeight: "bold",
    color: Colors.foreground,
    marginBottom: scaleSize(4),
  },
  subtitle: {
    color: Colors.white60,
  },
  inputContainer: {
    paddingHorizontal: scaleSize(48),
    marginBottom: scaleSize(20),
  },
  inputLabel: {
    color: Colors.white60,
    marginBottom: scaleSize(8),
  },
  errorText: {
    color: Colors.danger,
    marginTop: scaleSize(8),
  },
  buttonContainer: {
    paddingHorizontal: scaleSize(48),
    alignItems: "flex-start",
  },
});
