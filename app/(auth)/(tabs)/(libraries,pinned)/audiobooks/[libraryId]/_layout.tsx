import { Stack, useLocalSearchParams } from "expo-router";
import TopTabs from "expo-router/js-top-tabs";
import { useTranslation } from "react-i18next";
import { AudiobookLibraryIdContext } from "@/components/audiobooks/AudiobookLibraryContext";
import { chipTabsHeaderOptions } from "@/components/common/ChipTabBar";
import { ChipTabs } from "@/components/common/ChipTabs";
import { TopTabPage } from "@/components/common/TopTabPage";

// Opens on Listen now. Expo Router 58 dropped initialRouteName; without an
// anchor the tabs open on the first route by name.
export const unstable_settings = { anchor: "listen" };

const Layout = () => {
  const { libraryId } = useLocalSearchParams<{ libraryId: string }>();
  const { t } = useTranslation();

  return (
    <>
      <Stack.Screen
        options={{
          title: t("audiobooks.title"),
          ...chipTabsHeaderOptions,
        }}
      />
      <AudiobookLibraryIdContext value={libraryId}>
        <ChipTabs>
          {(tabBar) => (
            <TopTabs
              keyboardDismissMode='on-drag'
              tabBar={tabBar}
              screenLayout={(page) => <TopTabPage {...page} />}
              screenOptions={{
                animationEnabled: true,
                // TopTabPage says why, and does the waiting. See TopTabPage.test.tsx.
                lazy: false,
                swipeEnabled: true,
              }}
            >
              <TopTabs.Screen
                name='listen'
                options={{ title: t("audiobooks.tabs.listen_now") }}
              />
              <TopTabs.Screen
                name='books'
                options={{ title: t("audiobooks.tabs.books") }}
              />
              <TopTabs.Screen
                name='authors'
                options={{ title: t("audiobooks.tabs.authors") }}
              />
            </TopTabs>
          )}
        </ChipTabs>
      </AudiobookLibraryIdContext>
    </>
  );
};

export default Layout;
