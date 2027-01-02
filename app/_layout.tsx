// Must stay above every other import: it runs the storage migrations.
import "@/utils/bootstrap";
import "@/augmentations";
import { ActionSheetProvider } from "@expo/react-native-action-sheet";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api/session-api";
import NetInfo from "@react-native-community/netinfo";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { BackgroundTaskResult } from "expo-background-task";
import { Image } from "expo-image";
import { DarkTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { defineTask } from "expo-task-manager";
import { Provider as JotaiProvider, useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { type FC, type ReactNode, useEffect } from "react";
import { I18nextProvider } from "react-i18next";
import { Appearance, LogBox, Platform } from "react-native";
import { SystemBars } from "react-native-edge-to-edge";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { GlobalModal } from "@/components/GlobalModal";
import { OfflineProgressSync } from "@/components/OfflineProgressSync";
import { PendingAccountSaveModal } from "@/components/PendingAccountSaveModal";
import { ServerMessageNotice } from "@/components/ServerMessageNotice";
import { SeerrAutoLogin } from "@/components/seerr/SeerrAutoLogin";
import { SyncPlayPlaybackBridge } from "@/components/syncplay/SyncPlayPlaybackBridge";
import { HEADER_TRANSPARENT } from "@/constants/Header";
import { TV_LAUNCH_BACKGROUND_COLOR } from "@/constants/TVLaunch";
import { TOAST_MAX_FONT_SCALE } from "@/constants/Values";
import { ActionSheetInsets } from "@/hooks/useActionSheet";
import { useAppBadgeReset } from "@/hooks/useAppBadgeReset";
import { useAppLanguage, useShownLanguage } from "@/hooks/useAppLanguage";
import useRouter from "@/hooks/useAppRouter";
import { useNativePlayerLogBridge } from "@/hooks/useNativePlayerLogBridge";
import { useNativeQueryFocus } from "@/hooks/useNativeQueryFocus";
import { useNotificationActions } from "@/hooks/useNotificationActions";
import { useNotificationRegistration } from "@/hooks/useNotificationRegistration";
import { useNotificationSettingsLink } from "@/hooks/useNotificationSettingsLink";
import { usePushRegistration } from "@/hooks/usePushRegistration";
import { enableTVMenuKeyInterception } from "@/hooks/useTVBackHandler";
import i18n from "@/i18n";
import { AudiobookPlayerProvider } from "@/providers/AudiobookPlayerProvider";
import { DownloadProvider } from "@/providers/DownloadProvider";
import { GlobalModalProvider } from "@/providers/GlobalModalProvider";
import { InactivityProvider } from "@/providers/InactivityProvider";
import { IntroSheetProvider } from "@/providers/IntroSheetProvider";
import { apiAtom, JellyfinProvider } from "@/providers/JellyfinProvider";
import { MusicPlayerProvider } from "@/providers/MusicPlayerProvider";
import { NativePlayerProvider } from "@/providers/NativePlayerProvider";
import { NetworkStatusProvider } from "@/providers/NetworkStatusProvider";
import { PlaySettingsProvider } from "@/providers/PlaySettingsProvider";
import { ServerUrlProvider } from "@/providers/ServerUrlProvider";
import { SyncPlayProvider } from "@/providers/SyncPlayProvider";
import { WebSocketProvider } from "@/providers/WebSocketProvider";
import { WifiSsidProvider } from "@/providers/WifiSsidProvider";
import { setAppBadge } from "@/utils/appBadge";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import {
  BACKGROUND_FETCH_TASK,
  BACKGROUND_FETCH_TASK_SESSIONS,
} from "@/utils/background-tasks";
import { playerRouteOptions } from "@/utils/directPlayer/playerRouteOptions";
import { LogProvider } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { responseRoute } from "@/utils/notificationRoute";
import { Notifications } from "@/utils/notifications";
import {
  queryDehydrateOptions,
  withFailedRefreshes,
  withoutPersistedMutations,
  withoutRedundantSaves,
} from "@/utils/queryPersistence";
import { shouldRetryQuery } from "@/utils/queryRetry";
import { reportDataError, reportQueryError } from "@/utils/reportDataError";
import {
  applySentryConsent,
  initializeSentryIfConsented,
  wrapRootIfSentryEnabled,
} from "@/utils/sentry";
import { store as jotaiStore, store } from "@/utils/store";
import "react-native-reanimated";
import {
  configureReanimatedLogger,
  ReanimatedLogLevel,
} from "react-native-reanimated";
import { Toaster } from "sonner-native";

// Suppress harmless tvOS warning from react-native-gesture-handler
if (Platform.isTV) {
  LogBox.ignoreLogs(["HoverGestureHandler is not supported on tvOS"]);
}
const MobileEffects = Platform.isTV
  ? null
  : require("@/components/MobileEffects").MobileEffects;
const isAndroidTV = Platform.isTV && Platform.OS === "android";
const TVLaunchCover = isAndroidTV
  ? require("@/components/tv/TVLaunchCover").TVLaunchCover
  : null;

// @expo/react-native-action-sheet supplies a no-op context on TV.
// Keep BottomSheetModalProvider on every platform. Shared music routes
// mount closed sheets even though TV never presents them.
const MaybeActionSheetProvider: FC<{ children: ReactNode }> = Platform.isTV
  ? ({ children }) => <>{children}</>
  : ActionSheetProvider;

// Back from a deep link lands on the tabs. Expo Router 58 dropped the
// navigator's initialRouteName prop in favour of the layout's anchor.
export const unstable_settings = { anchor: "(auth)/(tabs)" };

// Disable strict mode warnings for reading shared values during render
configureReanimatedLogger({
  level: ReanimatedLogLevel.warn,
  strict: false,
});

// Crash reporting is on by default; this is a no-op if the user opted out
// (or a server admin locked it off). After startup, consent tracks the
// effective settings, so the switch, plugin-pushed defaults, and admin locks
// all take effect immediately.
initializeSentryIfConsented();
jotaiStore.sub(effectiveSettingsAtom, () => {
  // Ignore changes until the persisted settings hydrate; before that the
  // effective value is just defaults and would override a stored opt-out.
  if (jotaiStore.get(settingsAtom) === null) return;
  applySentryConsent(
    jotaiStore.get(effectiveSettingsAtom).sentryEnabled !== false,
  );
});

if (Notifications) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

// Keep the splash screen visible while we fetch resources
SplashScreen.preventAutoHideAsync();

// Set the animation options. This is optional.
SplashScreen.setOptions({
  duration: 500,
  fade: true,
});

// Cap expo-image's in-memory cache. Default is unbounded (maxMemoryCost=0),
// which on a 2GB Android TV box leads to ~200MB of decoded backdrops/posters
// pinned in RAM after browsing. Caps are intentionally tighter on TV (which
// has less RAM and runs alongside libmpv/MediaCodec) than on mobile.
// Cost is measured in bytes of decoded bitmap (ARGB8888 = 4 bytes/pixel).
try {
  Image.configureCache({
    maxMemoryCost: Platform.isTV
      ? 8 * 1024 * 1024 // ~8 MB on TV
      : 128 * 1024 * 1024, // ~128 MB on mobile
    maxDiskSize: 200 * 1024 * 1024, // 200 MB disk cache on all platforms
  });
} catch {
  // configureCache is a no-op on some platforms/versions; safe to ignore.
}

/**
 * Opens what a notification is about: one tapped while the app runs, and the one that opened
 * it. A button opens nothing.
 */
function useNotificationObserver() {
  const router = useRouter();

  useEffect(() => {
    if (Platform.isTV || !Notifications) return;
    const notifications = Notifications;

    let isMounted = true;

    // The notification the app was opened by, which is the one case the listener below
    // never sees: it is registered once the app is running, and by then the tap that
    // started it has been and gone. It read only a route sent ready made, which the
    // plugin does not send, so opening a notification from a closed app landed on the
    // home screen.
    notifications
      .getLastNotificationResponseAsync()
      .then(
        (response: { notification: any; actionIdentifier: string } | null) => {
          if (!isMounted) return;
          // A button is carried out by useNotificationActions, and opens nothing.
          const route = responseRoute(
            response,
            notifications.DEFAULT_ACTION_IDENTIFIER,
          );
          if (route) {
            router.push(route as never);
          }
        },
      );

    return () => {
      isMounted = false;
    };
  }, [router]);
}

if (!Platform.isTV) {
  // Named imports, which Metro loads on first use: a TV never loads these two.
  defineTask(BACKGROUND_FETCH_TASK_SESSIONS, async () => {
    console.log("TaskManager ~ sessions trigger");

    const api = store.get(apiAtom);
    if (api === null || api === undefined) return;

    const response = await getSessionApi(api).getSessions({
      activeWithinSeconds: 360,
    });

    const result = response.data.filter((s) => s.NowPlayingItem);
    await setAppBadge(result.length);

    return BackgroundTaskResult.Success;
  });

  defineTask(BACKGROUND_FETCH_TASK, async () => {
    console.log("TaskManager ~ trigger");
    // Background fetch task placeholder - currently unused
    return BackgroundTaskResult.Success;
  });
}

function RootLayout() {
  useNativeQueryFocus();
  Appearance.setColorScheme("dark");

  return (
    <GestureHandlerRootView
      style={{
        flex: 1,
        // Keep the root view opaque on Android TV so the native launch logo in
        // DecorView's windowBackground can never peek through after dismissal.
        ...(isAndroidTV && { backgroundColor: TV_LAUNCH_BACKGROUND_COLOR }),
      }}
    >
      <JotaiProvider store={jotaiStore}>
        <MaybeActionSheetProvider>
          <I18nextProvider i18n={i18n}>
            {/* Here and not beside it: ActionSheetProvider takes one child. */}
            {!Platform.isTV && <ActionSheetInsets />}
            <Layout />
          </I18nextProvider>
        </MaybeActionSheetProvider>
        {TVLaunchCover && <TVLaunchCover />}
      </JotaiProvider>
    </GestureHandlerRootView>
  );
}

// The profiler only mounts where a Sentry client can exist — an ordinary dev
// build never initializes one, and wrap would only warn about it there.
export default wrapRootIfSentryEnabled(RootLayout);

// Render-phase crashes anywhere in the tree get a retry screen instead of a
// blank app, and the error reaches Sentry with its component stack.
export { RouteErrorBoundary as ErrorBoundary } from "@/components/RouteErrorBoundary";

// Set up online manager for network-aware query behavior
onlineManager.setEventListener((setOnline) => {
  return NetInfo.addEventListener((state) => {
    setOnline(!!state.isConnected);
  });
});

// Every React Query failure funnels through reportDataError instead of
// needing per-call handlers; what it skips and why is in
// utils/reportDataError.ts.
const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: reportQueryError,
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) =>
      reportDataError("mutation", mutation.options.mutationKey, error),
  }),
  defaultOptions: {
    queries: {
      staleTime: 0, // Always stale - triggers background refetch on mount
      gcTime: 1000 * 60 * 60 * 24, // 24 hours - keep in cache for offline
      networkMode: "offlineFirst", // Return cache first, refetch if online
      refetchOnMount: true, // Refetch when component mounts
      refetchOnReconnect: true, // Refetch when network reconnects
      // App foreground refresh is opt-in: item and Seerr details request it.
      refetchOnWindowFocus: false,
      retry: shouldRetryQuery, // Never offline, nor for a stale id
    },
    mutations: {
      networkMode: "online", // Only run mutations when online
    },
  },
});

// Create MMKV-based persister for offline support. What it writes and what it
// restores is in utils/queryPersistence.ts.
const mmkvPersister = withoutPersistedMutations(
  withoutRedundantSaves(
    withFailedRefreshes(
      createSyncStoragePersister({
        storage: {
          getItem: (key) => storage.getString(key) ?? null,
          setItem: (key, value) => storage.set(key, value),
          removeItem: (key) => storage.remove(key),
        },
      }),
    ),
  ),
);

// Static objects at module scope: an inline literal in JSX would hand
// PersistQueryClientProvider and the Toaster a fresh reference on every Layout
// render, re-rendering their hosts for no reason.
const persistOptions = {
  persister: mmkvPersister,
  maxAge: 1000 * 60 * 60 * 24, // 24 hours max cache age
  dehydrateOptions: queryDehydrateOptions,
};

const toastOptions = {
  style: {
    backgroundColor: "#262626",
    borderColor: "#363639",
    borderWidth: 1,
  },
  titleStyle: {
    color: "white",
  },
};

// Any settings change would re-render the root through a bare settingsAtom
// subscription, but it only needs to know the settings have loaded.
const settingsLoadedAtom = selectAtom(settingsAtom, (s) => s !== null);

// Notification hooks are mobile-only. Hooks cannot be called conditionally,
// so they live in a component that TV never mounts.
function MobileNotificationEffects({ language }: { language: string }) {
  useNotificationObserver();
  useAppBadgeReset();
  useNotificationActions(queryClient);
  useNotificationSettingsLink();
  const expoPushToken = useNotificationRegistration();
  usePushRegistration(expoPushToken, language);
  return null;
}

function Layout() {
  const settingsLoaded = useAtomValue(settingsLoadedAtom);

  // Enable TV menu key interception so React Native handles it instead of tvOS
  useEffect(() => {
    enableTVMenuKeyInterception();
  }, []);

  // What the app is shown in, and what the plugin writes this device's
  // notifications in.
  const language = useShownLanguage();

  useAppLanguage(language, settingsLoaded, queryClient, Notifications);
  useNativePlayerLogBridge();

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={persistOptions}
    >
      {!Platform.isTV && <MobileNotificationEffects language={language} />}
      <JellyfinProvider>
        <InactivityProvider>
          <WifiSsidProvider>
            <ServerUrlProvider>
              <NetworkStatusProvider>
                <PlaySettingsProvider>
                  <LogProvider>
                    <WebSocketProvider>
                      <SyncPlayProvider>
                        <DownloadProvider>
                          <NativePlayerProvider>
                            <SyncPlayPlaybackBridge />
                            <MusicPlayerProvider>
                              <AudiobookPlayerProvider>
                                <GlobalModalProvider>
                                  <BottomSheetModalProvider>
                                    <IntroSheetProvider>
                                      <ThemeProvider value={DarkTheme}>
                                        <SystemBars
                                          style='light'
                                          hidden={false}
                                        />
                                        {MobileEffects && <MobileEffects />}
                                        <ServerMessageNotice />
                                        <Stack>
                                          <Stack.Screen
                                            name='(auth)/(tabs)'
                                            options={{
                                              headerShown: false,
                                              title: "",
                                              header: () => null,
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/player'
                                            options={playerRouteOptions()}
                                          />
                                          <Stack.Screen
                                            name='login'
                                            options={{
                                              headerShown: true,
                                              title: "",
                                              headerTransparent:
                                                HEADER_TRANSPARENT,
                                            }}
                                          />
                                          <Stack.Screen name='+not-found' />
                                          <Stack.Screen
                                            name='(auth)/tv-syncplay-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-option-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-library-sheet-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-library-list-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-subtitle-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-request-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-overview-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-season-select-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-issue-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-series-season-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='tv-login-option-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='tv-account-action-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='tv-account-select-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-user-switch-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                          <Stack.Screen
                                            name='(auth)/tv-user-switch-entry-modal'
                                            options={{
                                              headerShown: false,
                                              presentation: "transparentModal",
                                              animation: "fade",
                                            }}
                                          />
                                        </Stack>
                                        <Toaster
                                          duration={4000}
                                          toastOptions={toastOptions}
                                          closeButton
                                          maxFontSizeMultiplier={
                                            TOAST_MAX_FONT_SCALE
                                          }
                                        />
                                        {!Platform.isTV && <GlobalModal />}
                                        {!Platform.isTV && (
                                          <PendingAccountSaveModal />
                                        )}
                                        <SeerrAutoLogin />
                                        {!Platform.isTV && (
                                          <OfflineProgressSync />
                                        )}
                                      </ThemeProvider>
                                    </IntroSheetProvider>
                                  </BottomSheetModalProvider>
                                </GlobalModalProvider>
                              </AudiobookPlayerProvider>
                            </MusicPlayerProvider>
                          </NativePlayerProvider>
                        </DownloadProvider>
                      </SyncPlayProvider>
                    </WebSocketProvider>
                  </LogProvider>
                </PlaySettingsProvider>
              </NetworkStatusProvider>
            </ServerUrlProvider>
          </WifiSsidProvider>
        </InactivityProvider>
      </JellyfinProvider>
    </PersistQueryClientProvider>
  );
}
