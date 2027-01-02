import { Platform, ScrollView, View } from "react-native";
import { NotificationsSettings } from "@/components/settings/notifications/NotificationsSettings";
import { useClearHeader } from "@/hooks/useClearHeader";
import {
  useAdjustedListBottomInset,
  useSafeAreaInsets,
} from "@/hooks/useSafeAreaInsets";

export default function NotificationsSettingsPage() {
  const insets = useSafeAreaInsets();
  const header = useClearHeader();
  const bottomInset = useAdjustedListBottomInset();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      onScroll={header.onScroll}
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingBottom: bottomInset + 20,
      }}
    >
      <View
        className='p-4 flex flex-col'
        style={{
          paddingTop: Platform.OS === "android" ? header.inset + 10 : 0,
        }}
      >
        <NotificationsSettings />
      </View>
    </ScrollView>
  );
}
