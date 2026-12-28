import { Stack, useLocalSearchParams } from "expo-router";
import TopTabs from "expo-router/js-top-tabs";
import { useTranslation } from "react-i18next";
import { chipTabsHeaderOptions } from "@/components/common/ChipTabBar";
import { ChipTabs } from "@/components/common/ChipTabs";
import { TopTabPage } from "@/components/common/TopTabPage";
import { MusicLibraryIdContext } from "@/components/music/MusicLibraryContext";

// Opens on Suggestions. Expo Router 58 dropped initialRouteName; without an
// anchor the tabs open on the first route by name, Albums.
export const unstable_settings = { anchor: "suggestions" };

const Layout = () => {
  const { libraryId } = useLocalSearchParams<{ libraryId: string }>();
  const { t } = useTranslation();

  return (
    <>
      <Stack.Screen
        options={{
          title: t("music.title"),
          ...chipTabsHeaderOptions,
        }}
      />
      <MusicLibraryIdContext value={libraryId}>
        <ChipTabs>
          {(tabBar) => (
            <TopTabs
              keyboardDismissMode='none'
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
                name='suggestions'
                options={{ title: t("music.tabs.suggestions") }}
              />
              <TopTabs.Screen
                name='albums'
                options={{ title: t("music.tabs.albums") }}
              />
              <TopTabs.Screen
                name='artists'
                options={{ title: t("music.tabs.artists") }}
              />
              <TopTabs.Screen
                name='playlists'
                options={{ title: t("music.tabs.playlists") }}
              />
              <TopTabs.Screen
                name='songs'
                options={{ title: t("music.tabs.tracks") }}
              />
              <TopTabs.Screen
                name='folders'
                options={{ title: t("music.tabs.folders") }}
              />
            </TopTabs>
          )}
        </ChipTabs>
      </MusicLibraryIdContext>
    </>
  );
};

export default Layout;
