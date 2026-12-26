import { Stack } from "expo-router";
import {
  stackScreenOptions,
  tvTabIndexScreenOptions,
} from "@/components/stacks/NestedTabPageStack";

// The Settings tab of the TV bar (utils/tvTabs.ts): its root, the pages it opens
// and the page of a setting's choices, all pushed on this stack. The headers of
// the pushed ones stay hidden through stackScreenOptions.
export default function TVSettingsLayout() {
  return (
    <Stack screenOptions={stackScreenOptions}>
      <Stack.Screen name='index' options={tvTabIndexScreenOptions} />
    </Stack>
  );
}
