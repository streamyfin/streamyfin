import { Stack } from "expo-router";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { HeaderButton } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { MiniPlayerTabContent } from "@/components/music/MiniPlayerTabContent";
import {
  nestedTabPageScreenOptions,
  stackScreenOptions,
  watchlistSheetScreenOptions,
} from "@/components/stacks/NestedTabPageStack";
import useRouter from "@/hooks/useAppRouter";
import { useStreamystatsEnabled } from "@/hooks/useWatchlists";
import { SETTINGS_LAYOUT } from "@/utils/settings/layout";

// Each page of the settings, the account included, titled as the layout names it.
const SETTINGS_PAGES = [
  ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
  SETTINGS_LAYOUT.account,
];

// The menu sits under every page of this tab, whichever way it was reached: a
// page pushed from another tab (the intro sheet's Settings button, the link to
// the notification settings) still gets a back button to the menu. `(more)`
// sorts after `(home)`, so the anchor does not take cold boot away from Home;
// see the `(home)` layout.
export const unstable_settings = { anchor: "index" };

export default function MoreLayout() {
  const { t } = useTranslation();
  const router = useRouter();
  const streamystatsEnabled = useStreamystatsEnabled();

  return (
    <MiniPlayerTabContent>
      <Stack screenOptions={stackScreenOptions}>
        <Stack.Screen
          name='index'
          options={{
            headerShown: !Platform.isTV,
            headerTitle: t("tabs.more"),
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
          }}
        />
        <Stack.Screen
          name='favorites/index'
          options={{
            headerShown: !Platform.isTV,
            headerTitle: t("tabs.favorites"),
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
          }}
        />
        <Stack.Screen
          name='watchlists/index'
          options={{
            headerShown: !Platform.isTV,
            headerTitle: t("watchlists.title"),
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
            headerRight: streamystatsEnabled
              ? () => (
                  <HeaderButton
                    onPress={() => router.push("/watchlists/create")}
                  >
                    <HeaderIcon name='add' />
                  </HeaderButton>
                )
              : undefined,
          }}
        />
        <Stack.Screen
          name='sessions/index'
          options={{
            title: t("home.sessions.title"),
            headerShown: !Platform.isTV,
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
          }}
        />
        <Stack.Screen
          name='settings'
          options={{
            title: t("home.settings.settings_title"),
            headerShown: !Platform.isTV,
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
          }}
        />
        <Stack.Screen
          name='companion-login'
          options={{
            title: t("companion_login.title"),
            headerShown: !Platform.isTV,
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
          }}
        />
        {SETTINGS_PAGES.map((page) => (
          <Stack.Screen
            key={page.id}
            name={`settings/${page.id}/index`}
            options={{
              title: t(page.titleKey),
              headerShown: !Platform.isTV,
              headerBlurEffect: "none",
              headerTransparent: Platform.OS === "ios",
              headerShadowVisible: false,
            }}
          />
        ))}
        <Stack.Screen
          name='settings/logs/viewer/index'
          options={{
            title: t("home.settings.logs.logs_title"),
            headerShown: !Platform.isTV,
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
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
            headerBlurEffect: "none",
            headerTransparent: Platform.OS === "ios",
            headerShadowVisible: false,
          }}
        />
      </Stack>
    </MiniPlayerTabContent>
  );
}
