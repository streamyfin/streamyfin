import { BlurView } from "expo-blur";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  Pressable,
  StyleSheet,
  TVFocusGuideView,
  View,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TVPinPad } from "@/components/inputs/TVPinPad";
import { tvSheetBacking } from "@/components/tv/tvSheetBacking";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { verifyAccountPIN } from "@/utils/secureCredentials";
import { createSubmission } from "@/utils/submission";

interface TVPINEntryModalProps {
  visible: boolean;
  asStep?: boolean;
  onClose: () => void;
  onSuccess: () => void;
  onForgotPIN?: () => void;
  serverUrl: string;
  userId: string;
  username: string;
}

// PIN dot indicator
const PinDot: React.FC<{ filled: boolean; error: boolean }> = ({
  filled,
  error,
}) => (
  <View
    style={[
      styles.pinDot,
      filled && styles.pinDotFilled,
      error && styles.pinDotError,
    ]}
  />
);

// Forgot PIN link
const ForgotPINLink: React.FC<{
  onPress: () => void;
  label: string;
}> = ({ onPress, label }) => {
  const typography = useScaledTVTypography();
  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const animateTo = (v: number) =>
    Animated.timing(scale, {
      toValue: v,
      duration: 100,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();

  return (
    <Pressable
      onPress={onPress}
      onFocus={() => {
        setFocused(true);
        animateTo(1.05);
      }}
      onBlur={() => {
        setFocused(false);
        animateTo(1);
      }}
    >
      <Animated.View
        style={{
          transform: [{ scale }],
          paddingHorizontal: scaleSize(16),
          paddingVertical: scaleSize(10),
          borderRadius: scaleSize(8),
          backgroundColor: focused ? "rgba(255,255,255,0.15)" : "transparent",
        }}
      >
        <Text
          style={{
            fontSize: typography.callout,
            color: focused ? Colors.foreground : Colors.white50,
          }}
        >
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
};

export const TVPINEntryModal: React.FC<TVPINEntryModalProps> = ({
  visible,
  asStep = false,
  onClose,
  onSuccess,
  onForgotPIN,
  serverUrl,
  userId,
  username,
}) => {
  const typography = useScaledTVTypography();
  const { t } = useTranslation();
  const [isReady, setIsReady] = useState(false);
  const padReady = asStep || isReady;
  const [pinCode, setPinCode] = useState("");
  const [error, setError] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const verification = useRef<ReturnType<typeof createSubmission> | null>(null);

  // Login reuses the sheet. Reopening it must never revive a pending PIN check.
  useLayoutEffect(() => {
    if (!visible) return;
    const submission = createSubmission();
    verification.current = submission;
    return () => {
      submission.dismiss();
      verification.current = null;
    };
  }, [visible]);

  const close = useCallback(() => {
    verification.current?.dismiss();
    onClose();
  }, [onClose]);

  const overlayOpacity = useRef(new Animated.Value(asStep ? 1 : 0)).current;
  const contentScale = useRef(new Animated.Value(asStep ? 1 : 0.9)).current;
  const shakeAnimation = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      // The pad is remote-driven; an IME left open by the sign-in form only covers it.
      Keyboard.dismiss();
      setPinCode("");
      setError(false);
      setIsVerifying(false);

      // The picker has already laid out. Its first preferred digit must
      // mount in a visible panel, outside the login overlay's fade-in.
      if (asStep) return;
      overlayOpacity.setValue(0);
      contentScale.setValue(0.9);

      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 1,
          duration: 250,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(contentScale, {
          toValue: 1,
          duration: 300,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();

      const timer = setTimeout(() => setIsReady(true), 100);
      return () => clearTimeout(timer);
    }
    setIsReady(false);
  }, [visible, overlayOpacity, contentScale, asStep]);

  const shake = () => {
    Animated.sequence([
      Animated.timing(shakeAnimation, {
        toValue: 15,
        duration: 50,
        useNativeDriver: true,
      }),
      Animated.timing(shakeAnimation, {
        toValue: -15,
        duration: 50,
        useNativeDriver: true,
      }),
      Animated.timing(shakeAnimation, {
        toValue: 15,
        duration: 50,
        useNativeDriver: true,
      }),
      Animated.timing(shakeAnimation, {
        toValue: 0,
        duration: 50,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const handleNumberPress = async (num: string) => {
    if (isVerifying || pinCode.length >= 4) return;

    setError(false);
    const newPin = pinCode + num;
    setPinCode(newPin);

    // Auto-verify when 4 digits entered
    if (newPin.length === 4) {
      const submission = verification.current;
      if (!submission?.start()) return;
      setIsVerifying(true);
      const isValid = await verifyAccountPIN(serverUrl, userId, newPin).catch(
        () => false,
      );
      if (!submission.finish()) return;
      setIsVerifying(false);
      if (isValid) {
        onSuccess();
        setPinCode("");
      } else {
        setError(true);
        shake();
        setTimeout(() => {
          if (verification.current !== submission) return;
          setPinCode("");
          setError(false);
        }, 300);
      }
    }
  };

  const handleBackspace = () => {
    if (isVerifying) return;
    setError(false);
    setPinCode((prev) => prev.slice(0, -1));
  };

  const handleForgotPIN = () => {
    Alert.alert(t("pin.forgot_pin"), t("pin.forgot_pin_desc"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.continue"),
        style: "destructive",
        onPress: () => {
          close();
          onForgotPIN?.();
        },
      },
    ]);
  };

  // Login owns its overlay's Back press. The switch-user route handles its steps.
  useEffect(() => {
    if (!visible || asStep) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        close();
        return true;
      },
    );
    return () => subscription.remove();
  }, [visible, close, asStep]);

  if (!visible) return null;

  return (
    <Animated.View style={[styles.overlay, { opacity: overlayOpacity }]}>
      <Animated.View
        style={[
          styles.contentContainer,
          { transform: [{ scale: contentScale }] },
        ]}
      >
        <BlurView intensity={60} tint='dark' style={styles.blurContainer}>
          <TVFocusGuideView
            autoFocus
            trapFocusUp
            trapFocusDown
            trapFocusLeft
            trapFocusRight
            testID='tv-pin-panel'
            style={[styles.content, tvSheetBacking()]}
          >
            {/* Header */}
            <Text style={[styles.title, { fontSize: typography.body }]}>
              {t("pin.enter_pin")}
            </Text>
            <Text style={[styles.subtitle, { fontSize: typography.callout }]}>
              {username}
            </Text>

            {/* PIN Dots */}
            <Animated.View
              style={[
                styles.pinDotsContainer,
                { transform: [{ translateX: shakeAnimation }] },
              ]}
            >
              {[0, 1, 2, 3].map((i) => (
                <PinDot key={i} filled={pinCode.length > i} error={error} />
              ))}
            </Animated.View>

            {/* Number Pad */}
            <View style={styles.padContainer}>
              {/*
                The key remounts the pad once the sheet is ready: a preferred
                focus flip on an already mounted button is dropped when the
                background the focus sits on disabled in the sheet's own
                commit, while a mount-time preferred focus pulls it natively.
              */}
              <TVPinPad
                key={padReady ? "ready" : "boot"}
                onDigitPress={(digit) => void handleNumberPress(digit)}
                onBackspace={handleBackspace}
                hasTVPreferredFocus={padReady}
                announceDisabled={asStep}
                disabled={isVerifying}
                backspaceDisabled={pinCode.length === 0}
              />
            </View>

            {/* Forgot PIN */}
            {(asStep || onForgotPIN) && (
              <View style={styles.forgotContainer}>
                <ForgotPINLink
                  onPress={handleForgotPIN}
                  label={t("pin.forgot_pin")}
                />
              </View>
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
    backgroundColor: Colors.black80,
    justifyContent: "center",
    alignItems: "center",
    zIndex: 1000,
  },
  contentContainer: {
    width: "100%",
    maxWidth: 400,
  },
  blurContainer: {
    borderRadius: scaleSize(24),
    overflow: "hidden",
  },
  content: {
    padding: scaleSize(40),
    alignItems: "center",
  },
  title: {
    fontWeight: "bold",
    color: Colors.foreground,
    marginBottom: scaleSize(8),
    textAlign: "center",
  },
  subtitle: {
    color: Colors.white60,
    marginBottom: scaleSize(32),
    textAlign: "center",
  },
  pinDotsContainer: {
    flexDirection: "row",
    gap: scaleSize(16),
    marginBottom: scaleSize(32),
  },
  pinDot: {
    width: scaleSize(20),
    height: scaleSize(20),
    borderRadius: scaleSize(10),
    borderWidth: scaleSize(2),
    borderColor: "rgba(255,255,255,0.4)",
    backgroundColor: "transparent",
  },
  pinDotFilled: {
    backgroundColor: Colors.white,
    borderColor: Colors.white,
  },
  pinDotError: {
    borderColor: Colors.danger,
    backgroundColor: Colors.danger,
  },
  padContainer: {
    marginBottom: scaleSize(24),
  },
  forgotContainer: {
    marginTop: 8,
  },
});
