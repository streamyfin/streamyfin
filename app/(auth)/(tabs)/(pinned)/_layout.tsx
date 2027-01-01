import { Stack } from "expo-router";
import { useTranslation } from "react-i18next";
import { clearHeaderStack } from "@/components/common/ClearHeader";
import { MiniPlayerTabContent } from "@/components/music/MiniPlayerTabContent";
import {
  commonScreenOptions,
  nestedTabPageScreenOptions,
  stackScreenOptions,
  watchlistSheetScreenOptions,
} from "@/components/stacks/NestedTabPageStack";

/**
 * The tab of the library the user put in the phone's tab bar. The tabs layout
 * puts that library's own page at its root (hooks/usePinnedLibraryRoot.ts), and
 * what is opened there stays in the tab.
 */
export default function PinnedLibraryLayout() {
  const { t } = useTranslation();

  return (
    <MiniPlayerTabContent>
      <Stack
        screenOptions={stackScreenOptions}
        screenLayout={clearHeaderStack.screenLayout}
      >
        <Stack.Screen name='index' options={commonScreenOptions} />
        <Stack.Screen name='[libraryId]' options={commonScreenOptions} />
        <Stack.Screen
          name='upcoming'
          options={{ ...commonScreenOptions, title: t("upcoming.title") }}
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
          options={commonScreenOptions}
        />
      </Stack>
    </MiniPlayerTabContent>
  );
}
