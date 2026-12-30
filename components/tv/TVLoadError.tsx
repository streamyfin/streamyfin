import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TVGridRetry } from "./TVGridRetry";

/** The TV's LoadError, see components/common/LoadError. */
export function TVLoadError({
  onRetry,
  retrying = false,
  hasTVPreferredFocus,
}: {
  onRetry?: () => void;
  /** See useTVRetrying. Shows a spinner on Retry, which then does nothing. */
  retrying?: boolean;
  /** For a pushed screen where Retry is all there is to focus. */
  hasTVPreferredFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { body } = useScaledTVTypography();

  return (
    // Full width, for Retry's focus guide: the bar above is not centered, and
    // tvOS only moves the focus to what lies straight ahead.
    <View
      style={{ flexGrow: 1, alignSelf: "stretch", justifyContent: "center" }}
    >
      <Text
        style={{
          fontSize: body,
          color: Colors.foregroundMuted,
          textAlign: "center",
        }}
      >
        {t("common.something_went_wrong")}
      </Text>
      <TVGridRetry
        onRetry={() => {
          if (!retrying) onRetry?.();
        }}
        retrying={retrying}
        hasTVPreferredFocus={hasTVPreferredFocus}
      />
    </View>
  );
}
