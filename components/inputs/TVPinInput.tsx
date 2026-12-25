import React from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Text } from "@/components/common/Text";
import { TVPinPad } from "@/components/inputs/TVPinPad";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";

interface TVPinInputProps {
  value: string;
  onChangeText: (text: string) => void;
  length?: number;
  label?: string;
  hasTVPreferredFocus?: boolean;
  disabled?: boolean;
}

const PinDot: React.FC<{ filled: boolean }> = ({ filled }) => (
  <View style={[styles.pinDot, filled && styles.pinDotFilled]} />
);

export const TVPinInput: React.FC<TVPinInputProps> = ({
  value,
  onChangeText,
  length = 4,
  label,
  hasTVPreferredFocus,
  disabled = false,
}) => {
  const typography = useScaledTVTypography();
  const { t } = useTranslation();

  const appendDigit = (digit: string) => {
    if (value.length >= length) return;
    onChangeText(`${value}${digit}`);
  };

  return (
    <View style={styles.container}>
      {label && (
        <Text style={[styles.label, { fontSize: typography.callout }]}>
          {label}
        </Text>
      )}

      <View
        style={styles.pinDotsContainer}
        accessible
        accessibilityLabel={t("pin.digits_entered", {
          count: value.length,
          total: length,
        })}
        accessibilityLiveRegion='polite'
      >
        {Array.from({ length }, (_, index) => (
          <PinDot key={index} filled={value.length > index} />
        ))}
      </View>

      <TVPinPad
        onDigitPress={appendDigit}
        onBackspace={() => onChangeText(value.slice(0, -1))}
        hasTVPreferredFocus={hasTVPreferredFocus && value.length === 0}
        disabled={disabled}
        backspaceDisabled={value.length === 0}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
  },
  label: {
    color: Colors.white60,
    marginBottom: scaleSize(12),
  },
  pinDotsContainer: {
    flexDirection: "row",
    gap: scaleSize(16),
    marginBottom: scaleSize(24),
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
});
