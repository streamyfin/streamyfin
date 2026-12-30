import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button } from "@/components/Button";

/**
 * The end of a phone grid whose next page failed to load. The list only asks
 * again once it was scrolled away from its end, which a short one cannot be.
 */
export const GridRetry = ({
  onRetry,
  isRetrying,
}: {
  onRetry: () => void;
  /** The failure stays the list's state until the new try has ended. */
  isRetrying: boolean;
}) => {
  const { t } = useTranslation();
  return (
    // Not centred: the button's label is laid out in a share of its width, which
    // has to come from here. The sides keep it clear of the letter bar.
    <View style={{ paddingHorizontal: 40, paddingVertical: 16 }}>
      <Button onPress={onRetry} loading={isRetrying}>
        {t("home.retry")}
      </Button>
    </View>
  );
};
