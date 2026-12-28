import { Ionicons } from "@expo/vector-icons";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { Stack, useSegments } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { SystemBars } from "react-native-edge-to-edge";
import { RouteErrorBoundary } from "@/components/RouteErrorBoundary";
import { TabsIndexGate } from "@/components/TabsIndexGate";
import type { TVNavBarTab } from "@/components/tv/TVNavBar";
import { TVNavBar } from "@/components/tv/TVNavBar";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { usePanelReserve } from "@/hooks/usePanelReserve";
import { usePinnedLibraryRoot } from "@/hooks/usePinnedLibraryRoot";
import {
  NativeTabContentContext,
  useSafeAreaInsets,
  WindowBottomInsetContext,
} from "@/hooks/useSafeAreaInsets";
import { useTabBarLibrary } from "@/hooks/useTabBarLibrary";
import { useTabLabelPad } from "@/hooks/useTabLabelPad";
import {
  isAtTabRoot,
  isTabRoute,
  useTVHomeBackHandler,
  useTVTabRootBackHandler,
} from "@/hooks/useTVBackHandler";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import { eventBus } from "@/utils/eventBus";
import { libraryIcon, librarySymbol } from "@/utils/library/libraryIcons";
import {
  isTVTabGone,
  showsWatchlists,
  type TVTabGroup,
  tvTabGroups,
} from "@/utils/tvTabs";

// Catches a crash in this layout or a nested one before it reaches the root
// boundary. The fallback replaces the whole navigator, tab bar included, and
// retry remounts it fresh; the session, providers and root layout survive.
export { RouteErrorBoundary as ErrorBoundary };

export const unstable_settings = {
  // Both navigators below open on (home); Expo Router 58 reads the initial
  // route from the layout's anchor rather than an initialRouteName prop.
  anchor: "(home)",
  // A screen that crashes shows the fallback in its own place: the tab bar
  // and the other tabs stay, and retry renders only that screen again.
  // Covered by components/RouteErrorBoundary.test.tsx.
  screenErrorBoundary: RouteErrorBoundary,
};

function TVTabLayout() {
  const { t } = useTranslation();
  const segments = useSegments();
  const router = useRouter();

  const currentTab = segments.find(isTabRoute);
  const atTabRoot = isAtTabRoot(segments);
  const watchlists = useAtomValue(watchlistsShownAtom);

  const tabs: TVNavBarTab[] = useMemo(() => {
    const labels: Record<TVTabGroup, string> = {
      "(home)": t("tabs.home"),
      "(search)": t("tabs.search"),
      "(tv-favorites)": t("tabs.favorites"),
      "(tv-watchlists)": t("watchlists.title"),
      "(libraries)": t("tabs.library"),
      "(tv-settings)": t("tabs.settings"),
    };
    return tvTabGroups(watchlists).map((key) => ({ key, label: labels[key] }));
  }, [t, watchlists]);

  // A modal route sits outside the tab groups, so no segment names a tab while
  // one is open. Falling back to Home moved the bar's preferred focus there and
  // back, taking the focus off the control that opened the modal.
  const lastTab = useRef<string>("(home)");
  useLayoutEffect(() => {
    if (currentTab) lastTab.current = currentTab;
  }, [currentTab]);
  const activeTabKey = currentTab ?? lastTab.current;

  const handleTabChange = useCallback(
    (key: string) => {
      if (key === currentTab) return;

      if (key === "(home)") eventBus.emit("scrollToTop");
      if (key === "(search)") eventBus.emit("searchTabPressed");

      router.replace(`/(auth)/(tabs)/${key}`);
    },
    [currentTab, router],
  );

  const navigateHome = useCallback(() => {
    router.replace("/(auth)/(tabs)/(home)");
  }, [router]);
  useTVTabRootBackHandler(navigateHome, atTabRoot, currentTab);

  // A settings refresh can take Watchlists out of the bar while it is open;
  // tvOS's native tabs handle that themselves, this JS bar does not.
  const tabGone = isTVTabGone(currentTab, watchlists);
  useEffect(() => {
    if (tabGone) navigateHome();
  }, [tabGone, navigateHome]);

  return (
    <View style={{ flex: 1 }}>
      <SystemBars hidden={false} style='light' />
      <Stack screenOptions={{ headerShown: false, animation: "none" }} />
      <TVNavBar
        tabs={tabs}
        activeTabKey={activeTabKey}
        onTabChange={handleTabChange}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1000,
        }}
      />
    </View>
  );
}

// Keeps the Menu key's interception in step with the route. It reads the
// segments, which change on every navigation, so it is a component of its own
// and the layout above it does not re-render with them.
function TVHomeBackHandler() {
  useTVHomeBackHandler();
  return null;
}

// A component of its own for the same reason: it follows the pinned tab's stack.
function PinnedLibraryRoot() {
  usePinnedLibraryRoot();
  return null;
}

// A page's sheet opens in the nearest provider above it: on an iPad, one as wide
// as the page, or it would go under the player's panel.
const PageSheets =
  Platform.OS === "ios" && Platform.isPad ? BottomSheetModalProvider : Fragment;

function NativeTabsLayout() {
  const { t } = useTranslation();
  const { bottom: windowBottomInset } = useSafeAreaInsets();
  const panelReserve = usePanelReserve();
  const watchlists = useAtomValue(watchlistsShownAtom);
  // The search tab is a round button of its own, beside the capsule.
  const home = t("tabs.home");
  const library = t("tabs.library");
  const more = t("tabs.more");
  const pinned = useTabBarLibrary();
  const pinnedLabel = pinned?.Name ?? "";
  const padLabel = useTabLabelPad([
    home,
    library,
    ...(pinned ? [pinnedLabel] : []),
    more,
  ]);
  /** The bare label for a screen reader, once spaces widen the one on screen. */
  const spoken = (label: string) =>
    padLabel(label) === label ? undefined : label;

  return (
    <View testID='tabs-page' style={{ flex: 1, marginEnd: panelReserve }}>
      <SystemBars hidden={false} style='light' />
      <WindowBottomInsetContext.Provider value={windowBottomInset}>
        <PageSheets>
          <NativeTabs
            sidebarAdaptable={false}
            backgroundColor={Colors.surface}
            tintColor={Platform.isTV ? undefined : Colors.primary}
            indicatorColor={Colors.primarySubtle}
            // The mini player's row sits right above the tabs of each page.
            minimizeBehavior='never'
          >
            {/* tvOS reports focus coming back to the selected tab as a repeated
                selection, which pops the tab to its root: swiping up from a detail
                page closed it, and a page with nothing to focus yet, such as a
                watchlist while it loads, sends focus there at once and closed
                before it showed. No tab pops on TV. */}
            <NativeTabs.Trigger
              name='(home)'
              accessibilityLabel={spoken(home)}
              disablePopToTop={Platform.isTV}
              listeners={{ tabPress: () => eventBus.emit("scrollToTop") }}
            >
              <NativeTabs.Trigger.Label>
                {padLabel(home)}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon
                sf='house.fill'
                src={require("@/assets/icons/house.fill.png")}
              />
            </NativeTabs.Trigger>
            <NativeTabs.Trigger
              name='(search)'
              // On tvOS the search role turns the tab into a bare magnifier; without
              // it the tab keeps its label, as the TV bar always had.
              role={Platform.isTV ? undefined : "search"}
              // A search tab that activates its field when selected is left when
              // the field closes: iOS goes back to the previous tab. Without the
              // activation iOS 27 folds the tab into the bar, hence prominent.
              disableAutomaticSearchActivation
              prominent={!Platform.isTV}
              disablePopToTop={Platform.isTV}
              listeners={{ tabPress: () => eventBus.emit("searchTabPressed") }}
            >
              <NativeTabs.Trigger.Label>
                {t("tabs.search")}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon
                sf='magnifyingglass'
                src={require("@/assets/icons/magnifyingglass.png")}
              />
            </NativeTabs.Trigger>
            {/* The TV bar keeps every section as a tab (utils/tvTabs.ts). */}
            <NativeTabs.Trigger
              name='(tv-favorites)'
              hidden={!Platform.isTV}
              disablePopToTop
            >
              <NativeTabs.Trigger.Label>
                {t("tabs.favorites")}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon sf='heart.fill' />
            </NativeTabs.Trigger>
            <NativeTabs.Trigger
              name='(tv-watchlists)'
              hidden={!Platform.isTV || !watchlists}
              disablePopToTop
            >
              <NativeTabs.Trigger.Label>
                {t("watchlists.title")}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon sf='list.star' />
            </NativeTabs.Trigger>
            {/* See https://docs.expo.dev/router/advanced/native-tabs/#dismiss-behavior. */}
            <NativeTabs.Trigger
              name='(libraries)'
              accessibilityLabel={spoken(library)}
              disablePopToTop={Platform.isTV}
            >
              <NativeTabs.Trigger.Label>
                {padLabel(library)}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon
                sf='rectangle.stack.fill'
                src={require("@/assets/icons/rectangle.stack.fill.png")}
              />
            </NativeTabs.Trigger>
            {/* A library the user gave a tab of its own. One at most: iOS and
                Android both stop at five tabs. */}
            <NativeTabs.Trigger
              name='(pinned)'
              accessibilityLabel={spoken(pinnedLabel)}
              hidden={!pinned}
              disablePopToTop={Platform.isTV}
            >
              <NativeTabs.Trigger.Label>
                {padLabel(pinnedLabel)}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon
                sf={librarySymbol(pinned)}
                src={
                  <NativeTabs.Trigger.VectorIcon
                    family={Ionicons}
                    name={libraryIcon(pinned)}
                  />
                }
              />
            </NativeTabs.Trigger>
            {/* Favorites, watchlists, downloads, custom links, sessions and
                settings: the phone bar keeps four tabs of its own, the rest is
                in this menu. */}
            <NativeTabs.Trigger
              name='(more)'
              accessibilityLabel={spoken(more)}
              hidden={Platform.isTV}
              testID='more-tab'
            >
              <NativeTabs.Trigger.Label>
                {padLabel(more)}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon
                sf='ellipsis'
                src={require("@/assets/icons/ellipsis.png")}
              />
            </NativeTabs.Trigger>
            <NativeTabs.Trigger
              name='(tv-settings)'
              hidden={!Platform.isTV}
              disablePopToTop
            >
              <NativeTabs.Trigger.Label>
                {t("tabs.settings")}
              </NativeTabs.Trigger.Label>
              <NativeTabs.Trigger.Icon sf='gearshape.fill' />
            </NativeTabs.Trigger>
          </NativeTabs>
        </PageSheets>
      </WindowBottomInsetContext.Provider>
    </View>
  );
}

// Only the two settings that build the tab set: a plugin refresh touching any
// other setting must not knock the tab bar into a re-render.
const watchlistsShownAtom = selectAtom(effectiveSettingsAtom, showsWatchlists);

// Covered by components/TabsIndexGate.test.tsx and components/TabsIndexGate.perf-test.tsx.
export default function TabLayout() {
  const isAndroidTV = Platform.isTV && Platform.OS === "android";
  return (
    <TabsIndexGate>
      <TVHomeBackHandler />
      {isAndroidTV ? (
        <TVTabLayout />
      ) : (
        <NativeTabContentContext.Provider value>
          {!Platform.isTV && <PinnedLibraryRoot />}
          <NativeTabsLayout />
        </NativeTabContentContext.Provider>
      )}
    </TabsIndexGate>
  );
}
