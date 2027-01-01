import { useTranslation } from "react-i18next";
import { TouchableOpacity } from "react-native";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { useHeldBackHeaders } from "@/hooks/useHeldBackHeaders";
import type { IntegrationKey } from "@/utils/customHeaders";

/** Says which address an integration's headers do not go to, and sends them there. */
export function HeldBackHeaders({
  integrationKey,
}: {
  integrationKey: IntegrationKey;
}) {
  const { t } = useTranslation();
  const { heldBack, send } = useHeldBackHeaders(integrationKey);
  if (!heldBack) return null;
  return (
    <View className='bg-surface rounded-xl p-3 mt-2'>
      <Text className='text-xs text-foreground-soft'>
        {t("custom_headers.held_back", { address: heldBack })}
      </Text>
      <TouchableOpacity
        accessibilityRole='button'
        onPress={send}
        style={{ paddingTop: 12, paddingBottom: 4 }}
      >
        <Text className='text-sm text-accent'>
          {t("custom_headers.send_to", { address: heldBack })}
        </Text>
      </TouchableOpacity>
    </View>
  );
}
