import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppState } from "react-native";
import { TouchableOpacity, View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { Notifications } from "@/utils/notifications";
import { openNotificationSettings } from "@/utils/openNotificationSettings";

/** Says when the phone itself blocks the app's notifications, whatever is chosen below. */
export const NotificationPermissionBanner: React.FC = () => {
  const { t } = useTranslation();
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    // Null on TV, which has no notification permission to ask about.
    const notifications = Notifications;
    if (!notifications) return;
    const check = () =>
      notifications
        .getPermissionsAsync()
        .then(({ status }) => setBlocked(status !== "granted"));
    void check();
    // Back from the system settings, the answer may have changed.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => subscription.remove();
  }, []);

  if (!blocked) return null;

  return (
    <View className='mb-4 rounded-xl border border-danger/50 bg-danger-subtle p-3'>
      <Text className='font-semibold text-foreground'>
        {t("home.settings.notifications.blocked.title")}
      </Text>
      <Text className='mt-1 text-xs text-foreground-muted'>
        {t("home.settings.notifications.blocked.body")}
      </Text>
      <TouchableOpacity
        onPress={() => void openNotificationSettings()}
        className='mt-2'
      >
        <Text className='font-semibold text-accent'>
          {t("home.settings.notifications.blocked.open")}
        </Text>
      </TouchableOpacity>
    </View>
  );
};
