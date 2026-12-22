import { Platform, ScrollView, View } from "react-native";
import { NotificationsSettings } from "@/components/settings/notifications/NotificationsSettings";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";

export default function NotificationsSettingsPage() {
  const insets = useSafeAreaInsets();
  const bottomInset = useAdjustedListBottomInset();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingBottom: bottomInset + 20,
      }}
    >
      <View
        className='p-4 flex flex-col'
        style={{ paddingTop: Platform.OS === "android" ? 10 : 0 }}
      >
        <NotificationsSettings />
      </View>
    </ScrollView>
  );
}
