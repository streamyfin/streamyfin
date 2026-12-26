import { useTranslation } from "react-i18next";
import { TVFocusGuideView } from "react-native";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TVButton } from "./TVButton";

export function TVGridRetry({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  const { body } = useScaledTVTypography();

  return (
    <TVFocusGuideView
      autoFocus
      style={{ alignItems: "center", paddingVertical: 12 }}
    >
      <TVButton variant='secondary' onPress={onRetry}>
        <Text style={{ color: "#FFFFFF", fontSize: body }}>
          {t("home.retry")}
        </Text>
      </TVButton>
    </TVFocusGuideView>
  );
}
