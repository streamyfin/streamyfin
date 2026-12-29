import { Slot, Stack } from "expo-router";
import TopTabs from "expo-router/js-top-tabs";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { TopTabPage } from "@/components/common/TopTabPage";
import { Colors } from "@/constants/Colors";

// Opens on Programs. Expo Router 58 dropped initialRouteName; without an
// anchor the tabs open on the first route by name, Channels.
export const unstable_settings = { anchor: "programs" };

// Spec: components/livetv/liveTvTabs.test.tsx, since a file here would be a route.
const Layout = () => {
  const { t } = useTranslation();
  // On TV, skip the Material Top Tab Navigator and render children directly
  // The TV version handles its own tab navigation internally
  if (Platform.isTV) {
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <Slot />
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: t("live_tv.title") }} />
      <TopTabs
        keyboardDismissMode='none'
        screenLayout={(page) => <TopTabPage {...page} />}
        screenOptions={{
          tabBarBounces: true,
          tabBarLabelStyle: { fontSize: 10 },
          // A long name widens its tab instead of breaking in the middle.
          tabBarItemStyle: { width: "auto", minWidth: 100 },
          tabBarStyle: { backgroundColor: "black" },
          animationEnabled: true,
          // TopTabPage says why, and does the waiting. See TopTabPage.test.tsx.
          lazy: false,
          swipeEnabled: true,
          tabBarIndicatorStyle: { backgroundColor: Colors.primary },
          tabBarScrollEnabled: true,
        }}
      >
        <TopTabs.Screen
          name='programs'
          options={{ title: t("live_tv.tabs.programs") }}
        />
        <TopTabs.Screen
          name='guide'
          options={{ title: t("live_tv.tabs.guide") }}
        />
        <TopTabs.Screen
          name='channels'
          options={{ title: t("live_tv.tabs.channels") }}
        />
        <TopTabs.Screen
          name='recordings'
          options={{ title: t("live_tv.tabs.recordings") }}
        />
      </TopTabs>
    </>
  );
};

export default Layout;
