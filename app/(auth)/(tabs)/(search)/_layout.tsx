import { Stack } from "expo-router";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { clearHeaderStack } from "@/components/common/ClearHeader";
import { MiniPlayerTabContent } from "@/components/music/MiniPlayerTabContent";
import {
  nestedTabPageScreenOptions,
  stackScreenOptions,
  watchlistSheetScreenOptions,
} from "@/components/stacks/NestedTabPageStack";
import { HEADER_TRANSPARENT } from "@/constants/Header";

export default function SearchLayout() {
  const { t } = useTranslation();
  return (
    <MiniPlayerTabContent>
      <Stack
        screenOptions={stackScreenOptions}
        screenLayout={clearHeaderStack.screenLayout}
      >
        <Stack.Screen
          name='index'
          options={{
            headerShown: !Platform.isTV,
            title: t("tabs.search"),
            headerTransparent: HEADER_TRANSPARENT,
            headerShadowVisible: false,
          }}
        />
        {Object.entries(nestedTabPageScreenOptions).map(([name, options]) => (
          <Stack.Screen key={name} name={name} options={options} />
        ))}
        {Object.entries(watchlistSheetScreenOptions(t)).map(
          ([name, options]) => (
            <Stack.Screen key={name} name={name} options={options} />
          ),
        )}
        <Stack.Screen
          name='collections/[collectionId]'
          options={{
            title: "",
            headerShown: !Platform.isTV,
            headerTransparent: HEADER_TRANSPARENT,
            headerShadowVisible: false,
          }}
        />
      </Stack>
    </MiniPlayerTabContent>
  );
}
