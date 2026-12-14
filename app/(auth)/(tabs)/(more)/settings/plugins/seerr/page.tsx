import { ScrollView, View } from "react-native";
import { SeerrSettings } from "@/components/settings/Seerr";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

export default function SeerrPluginPage() {
  useDismissKeyboardOnLeave();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <View className='p-4'>
        <SeerrSettings />
      </View>
    </ScrollView>
  );
}
