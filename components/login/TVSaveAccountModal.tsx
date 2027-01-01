import { Ionicons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TVFocusGuideView,
  View,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TVPinInput } from "@/components/inputs/TVPinInput";
import { TVOptionCard, useTVFocusAnimation } from "@/components/tv";
import { tvSheetBacking } from "@/components/tv/tvSheetBacking";
import {
  useScaledTVTypography,
  useTVTextGrowth,
} from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import type { AccountSecurityType } from "@/utils/secureCredentials";

interface TVSaveAccountModalProps {
  visible: boolean;
  onClose: () => void;
  onSave: (securityType: AccountSecurityType, pinCode?: string) => void;
  username: string;
  /**
   * Off when no password is known to work for the account, as after a Quick
   * Connect sign-in: an account that signs in through single sign-on has none.
   */
  allowPassword?: boolean;
}

interface SecurityOption {
  type: AccountSecurityType;
  titleKey: string;
  descriptionKey: string;
  icon: keyof typeof Ionicons.glyphMap;
}

const SECURITY_OPTIONS: SecurityOption[] = [
  {
    type: "none",
    titleKey: "save_account.no_protection",
    descriptionKey: "save_account.no_protection_desc",
    icon: "flash-outline",
  },
  {
    type: "pin",
    titleKey: "save_account.pin_code",
    descriptionKey: "save_account.pin_code_desc",
    icon: "keypad-outline",
  },
  {
    type: "password",
    titleKey: "save_account.password",
    descriptionKey: "save_account.password_desc",
    icon: "lock-closed-outline",
  },
];

// Custom Save Button with TV focus
const TVSaveButton: React.FC<{
  onPress: () => void;
  label: string;
  disabled?: boolean;
  hasTVPreferredFocus?: boolean;
}> = ({ onPress, label, disabled = false, hasTVPreferredFocus = false }) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.05, duration: 120 });

  return (
    <Pressable
      onPress={onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityRole='button'
      accessibilityLabel={label}
      // Android wires accessibilityState.disabled to View.setEnabled, which
      // unfocuses the button and kills the preferred-focus flip, so only
      // tvOS gets the metadata.
      accessibilityState={Platform.OS === "ios" ? { disabled } : undefined}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: focused
              ? "#fff"
              : disabled
                ? "#4a4a4a"
                : "rgba(255,255,255,0.15)",
            paddingHorizontal: scaleSize(24),
            paddingVertical: scaleSize(14),
            borderRadius: scaleSize(10),
            flexDirection: "row",
            alignItems: "center",
            gap: scaleSize(8),
            opacity: disabled ? 0.5 : 1,
          },
        ]}
      >
        <Ionicons
          name='checkmark'
          size={scaleSize(20)}
          color={focused ? "#000" : "#fff"}
        />
        <Text
          style={{
            fontSize: typography.callout,
            color: focused ? "#000" : "#fff",
            fontWeight: "600",
          }}
        >
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
};

// Back Button for PIN step
const TVBackButton: React.FC<{
  onPress: () => void;
  label: string;
  hasTVPreferredFocus?: boolean;
}> = ({ onPress, label, hasTVPreferredFocus = false }) => {
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.05, duration: 120 });

  return (
    <Pressable
      onPress={onPress}
      onFocus={handleFocus}
      onBlur={handleBlur}
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityRole='button'
      accessibilityLabel={label}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: focused ? "#fff" : "rgba(255,255,255,0.15)",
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
          name='chevron-back'
          size={scaleSize(20)}
          color={focused ? "#000" : "rgba(255,255,255,0.8)"}
        />
        <Text
          style={{
            fontSize: typography.callout,
            color: focused ? "#000" : "rgba(255,255,255,0.8)",
            fontWeight: "500",
          }}
        >
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
};

export const TVSaveAccountModal: React.FC<TVSaveAccountModalProps> = ({
  visible,
  onClose,
  onSave,
  username,
  allowPassword = true,
}) => {
  const typography = useScaledTVTypography();
  const textGrowth = useTVTextGrowth();
  const { t } = useTranslation();
  const [isReady, setIsReady] = useState(false);
  const [step, setStep] = useState<"select" | "pin">("select");
  const [selectedType, setSelectedType] = useState<AccountSecurityType>("none");
  const [pinCode, setPinCode] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);

  // Use useState for focus tracking (per TV focus guide)
  const [firstCardRef, setFirstCardRef] = useState<ViewInstance | null>(null);

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const sheetTranslateY = useRef(new Animated.Value(200)).current;

  useEffect(() => {
    if (visible) {
      // The pad is remote-driven; an IME left open by the sign-in form only
      // covers it.
      Keyboard.dismiss();
      // Reset state when opening
      setStep("select");
      setSelectedType("none");
      setPinCode("");
      setPinError(null);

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

  // Focus the first card when ready
  useEffect(() => {
    if (isReady && firstCardRef && step === "select") {
      const timer = setTimeout(() => {
        (firstCardRef as any)?.requestTVFocus?.();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isReady, firstCardRef, step]);

  const handleOptionSelect = (type: AccountSecurityType) => {
    setSelectedType(type);
    if (type === "pin") {
      setStep("pin");
      setPinCode("");
      setPinError(null);
    } else {
      // For "none" or "password", save immediately
      onSave(type);
      resetAndClose();
    }
  };

  const handlePinSave = () => {
    if (pinCode.length !== 4) {
      setPinError(t("pin.enter_4_digits"));
      return;
    }
    onSave("pin", pinCode);
    resetAndClose();
  };

  const handleBack = () => {
    setStep("select");
    setPinCode("");
    setPinError(null);
  };

  const resetAndClose = () => {
    setStep("select");
    setSelectedType("none");
    setPinCode("");
    setPinError(null);
    onClose();
  };

  // The sheet is an overlay, not a route, so the remote's back button
  // would pop the page below unless it is intercepted here. Back steps
  // out of PIN entry before closing.
  useEffect(() => {
    if (!visible) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        if (step === "pin") {
          setStep("select");
        } else {
          onClose();
        }
        return true;
      },
    );
    return () => subscription.remove();
  }, [visible, step, onClose]);

  if (!visible) return null;

  return (
    <Animated.View style={[styles.overlay, { opacity: overlayOpacity }]}>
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
            testID='tv-save-account-panel'
            style={[styles.content, tvSheetBacking()]}
          >
            {/* Header */}
            <View style={styles.header}>
              <Text style={[styles.title, { fontSize: typography.body }]}>
                {t("save_account.title")}
              </Text>
              <Text style={[styles.subtitle, { fontSize: typography.callout }]}>
                {username}
              </Text>
            </View>

            {step === "select" ? (
              // Security selection step
              <>
                <Text
                  style={[
                    styles.sectionTitle,
                    { fontSize: typography.callout },
                  ]}
                >
                  {t("save_account.security_option")}
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={styles.scrollView}
                  contentContainerStyle={styles.scrollContent}
                >
                  {SECURITY_OPTIONS.filter(
                    (option) => allowPassword || option.type !== "password",
                  ).map((option, index) => (
                    <TVOptionCard
                      key={option.type}
                      ref={index === 0 ? setFirstCardRef : undefined}
                      label={t(option.titleKey)}
                      sublabel={t(option.descriptionKey)}
                      selected={selectedType === option.type}
                      hasTVPreferredFocus={isReady && index === 0}
                      onPress={() => handleOptionSelect(option.type)}
                      width={scaleSize(220) * textGrowth}
                      height={scaleSize(100) * textGrowth}
                    />
                  ))}
                </ScrollView>
              </>
            ) : (
              // PIN entry step
              <>
                <Text
                  style={[
                    styles.sectionTitle,
                    { fontSize: typography.callout },
                  ]}
                >
                  {t("pin.setup_pin")}
                </Text>
                <View style={styles.pinContainer}>
                  <TVPinInput
                    value={pinCode}
                    onChangeText={(text) => {
                      setPinCode(text);
                      setPinError(null);
                    }}
                    length={4}
                    hasTVPreferredFocus={isReady}
                  />
                  {pinError && (
                    <Text
                      style={[
                        styles.errorText,
                        { fontSize: typography.callout },
                      ]}
                    >
                      {pinError}
                    </Text>
                  )}
                </View>

                {isReady && (
                  <View style={styles.buttonRow}>
                    <TVBackButton
                      onPress={handleBack}
                      label={t("common.back")}
                    />
                    <TVSaveButton
                      hasTVPreferredFocus={pinCode.length === 4}
                      onPress={handlePinSave}
                      label={t("save_account.save_button")}
                      disabled={pinCode.length !== 4}
                    />
                  </View>
                )}
              </>
            )}
          </TVFocusGuideView>
        </BlurView>
      </Animated.View>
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
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "flex-end",
    zIndex: 1000,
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
    marginBottom: scaleSize(20),
  },
  title: {
    fontWeight: "bold",
    color: "#fff",
    marginBottom: scaleSize(4),
  },
  subtitle: {
    color: "rgba(255,255,255,0.6)",
  },
  sectionTitle: {
    fontWeight: "500",
    color: "rgba(255,255,255,0.6)",
    marginBottom: scaleSize(16),
    paddingHorizontal: scaleSize(48),
    textTransform: "uppercase",
    letterSpacing: 1,
  },
  scrollView: {
    overflow: "visible",
  },
  scrollContent: {
    paddingHorizontal: scaleSize(48),
    paddingVertical: scaleSize(10),
    gap: scaleSize(12),
  },
  buttonRow: {
    marginTop: scaleSize(20),
    paddingHorizontal: scaleSize(48),
    flexDirection: "row",
    justifyContent: "center",
    gap: scaleSize(16),
    alignItems: "center",
  },
  pinContainer: {
    paddingHorizontal: scaleSize(48),
    alignItems: "center",
    marginBottom: scaleSize(10),
  },
  errorText: {
    color: "#ef4444",
    marginTop: scaleSize(12),
    textAlign: "center",
  },
});
