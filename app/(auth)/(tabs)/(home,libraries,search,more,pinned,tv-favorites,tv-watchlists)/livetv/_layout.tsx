import { Slot, Stack } from "expo-router";
import TopTabs, { type MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { ChipTabs } from "@/components/common/ChipTabs";
import { TopTabPage } from "@/components/common/TopTabPage";
import { Colors } from "@/constants/Colors";

// Opens on Programs. Expo Router 58 dropped initialRouteName; without an
// anchor the tabs open on the first route by name, Channels.
export const unstable_settings = { anchor: "programs" };

const TABS = ["programs", "guide", "channels", "recordings"] as const;

type TabBar = (props: MaterialTopTabBarProps) => ReactElement;

/** On Android the tabs are chips below the clear header, as on the music pages. */
const withTabBar = (tabs: (tabBar?: TabBar) => ReactElement) =>
  Platform.OS === "android" ? <ChipTabs>{tabs}</ChipTabs> : tabs();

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
      {withTabBar((tabBar) => (
        <TopTabs
          keyboardDismissMode='none'
          tabBar={tabBar}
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
          {TABS.map((name) => (
            <TopTabs.Screen
              key={name}
              name={name}
              options={{ title: t(`live_tv.tabs.${name}`) }}
            />
          ))}
        </TopTabs>
      ))}
    </>
  );
};

export default Layout;
