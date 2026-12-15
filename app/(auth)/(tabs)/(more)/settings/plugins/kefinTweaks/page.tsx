import { ScrollView, View } from "react-native";
import { KefinTweaksSettings } from "@/components/settings/KefinTweaks";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

export default function KefinTweaksPage() {
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <View className='px-4 pt-4'>
        <KefinTweaksSettings />
      </View>
    </ScrollView>
  );
}
