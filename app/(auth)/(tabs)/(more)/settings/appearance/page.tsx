import { Platform, ScrollView, View } from "react-native";
import { AppearanceSettings } from "@/components/settings/AppearanceSettings";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

export default function AppearancePage() {
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <View
        className='p-4 flex flex-col'
        style={{ paddingTop: Platform.OS === "android" ? 10 : 0 }}
      >
        <AppearanceSettings />
        <View className='h-24' />
      </View>
    </ScrollView>
  );
}
