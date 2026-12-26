import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { Text } from "@/components/common/Text";
import { TVButton } from "@/components/tv";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useTVIssueModal } from "@/hooks/useTVIssueModal";
import { useTVModalOpener } from "@/hooks/useTVModalOpener";
import type { TVIssueModalState } from "@/utils/atoms/tvIssueModal";
import { scaleSize } from "@/utils/scaleSize";

/**
 * Opens the TV's report sheet, in Seerr's yellow, and takes the focus back
 * once the sheet closes.
 */
export const TVReportIssueButton = ({
  report,
  disabled,
  hasTVPreferredFocus,
}: {
  report: Omit<NonNullable<TVIssueModalState>, "seerrServerUrl">;
  disabled?: boolean;
  hasTVPreferredFocus?: boolean;
}) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const { showIssueModal } = useTVIssueModal();
  const opener = useTVModalOpener({
    onPress: () => showIssueModal(report),
    hasTVPreferredFocus,
  });

  return (
    <TVButton
      variant='warning'
      refSetter={opener.ref}
      hasTVPreferredFocus={opener.hasTVPreferredFocus}
      onPress={opener.onPress}
      disabled={disabled}
    >
      <Ionicons
        name='warning-outline'
        size={scaleSize(28)}
        color='#FFFFFF'
        style={{ marginRight: scaleSize(10) }}
      />
      <Text
        numberOfLines={1}
        style={{
          fontSize: typography.callout,
          fontWeight: "bold",
          color: "#FFFFFF",
        }}
      >
        {t("seerr.report_issue_button")}
      </Text>
    </TVButton>
  );
};
