import { View } from "react-native-css/components";
import { Loader } from "@/components/Loader";

/**
 * What the tab's stack starts on, until the tabs layout puts the library in its
 * place (hooks/usePinnedLibraryRoot.ts), which is before the tab is opened.
 */
export default function PinnedLibraryIndex() {
  return (
    <View className='flex-1 items-center justify-center'>
      <Loader />
    </View>
  );
}
