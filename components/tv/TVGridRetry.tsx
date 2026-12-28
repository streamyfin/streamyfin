import { useTranslation } from "react-i18next";
import { TVFocusGuideView } from "react-native";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TVButton } from "./TVButton";

interface Props {
  onRetry: () => void;
  /** Shows a spinner. The button stays enabled: a disabled one loses the focus. */
  retrying?: boolean;
}

export function TVGridRetry({ onRetry, retrying = false }: Props) {
  const { t } = useTranslation();
  const { body } = useScaledTVTypography();

  return (
    <TVFocusGuideView
      autoFocus
      style={{ alignItems: "center", paddingVertical: 12 }}
    >
      <TVButton variant='secondary' onPress={onRetry}>
        {retrying ? (
          <Loader accessibilityLabel={t("home.retry")} />
        ) : (
          <Text style={{ color: "#FFFFFF", fontSize: body }}>
            {t("home.retry")}
          </Text>
        )}
      </TVButton>
    </TVFocusGuideView>
  );
}
