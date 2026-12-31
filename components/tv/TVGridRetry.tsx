import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, TVFocusGuideView, View } from "react-native";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TVButton } from "./TVButton";

interface Props {
  onRetry: () => void;
  /** Shows a spinner. The button stays enabled: a disabled one loses the focus. */
  retrying?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
  hasTVPreferredFocus?: boolean;
}

export function TVGridRetry({
  onRetry,
  retrying = false,
  onFocus,
  onBlur,
  hasTVPreferredFocus,
}: Props) {
  const { t } = useTranslation();
  const { body } = useScaledTVTypography();

  return (
    <TVFocusGuideView
      autoFocus
      style={{ alignItems: "center", paddingVertical: 12 }}
    >
      <TVButton
        variant='secondary'
        onPress={onRetry}
        onFocus={onFocus}
        onBlur={onBlur}
        hasTVPreferredFocus={hasTVPreferredFocus}
      >
        <View>
          {/* Keeps its room under the spinner, or the button grows and moves
              the text above it. */}
          <Text
            style={{
              color: "#FFFFFF",
              fontSize: body,
              opacity: retrying ? 0 : 1,
            }}
          >
            {t("home.retry")}
          </Text>
          {retrying && (
            <Loader
              // "large" is taller than the button on Android. iOS takes no number.
              size={Platform.OS === "android" ? body * 1.5 : "large"}
              style={StyleSheet.absoluteFill}
            />
          )}
        </View>
      </TVButton>
    </TVFocusGuideView>
  );
}
