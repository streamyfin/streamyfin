import { Stack, useLocalSearchParams } from "expo-router";
import TopTabs from "expo-router/js-top-tabs";
import { useTranslation } from "react-i18next";
import { ChipTabBar } from "@/components/common/ChipTabBar";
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
          headerStyle: { backgroundColor: "black" },
          headerShadowVisible: false,
        }}
      />
      <MusicLibraryIdContext value={libraryId}>
        <TopTabs
          keyboardDismissMode='none'
          tabBar={(props) => <ChipTabBar {...props} />}
          screenOptions={{
            animationEnabled: true,
            lazy: true,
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
      </MusicLibraryIdContext>
    </>
  );
};

export default Layout;
