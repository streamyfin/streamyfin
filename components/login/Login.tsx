import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import axios from "axios";
import { Image } from "expo-image";
import { useNavigation } from "expo-router";
import { t } from "i18next";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  type NativeEventSubscription,
  Platform,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { toast } from "sonner-native";
import { Button } from "@/components/Button";
import { HeaderButton } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { Input } from "@/components/common/Input";
import { InertSwitch } from "@/components/common/SettingSwitch";
import { Text } from "@/components/common/Text";
import JellyfinServerDiscovery from "@/components/JellyfinServerDiscovery";
import { QuickConnectCodeModal } from "@/components/login/QuickConnectCodeModal";
import { PreviousServersList } from "@/components/PreviousServersList";
import { CustomHeaderSheet } from "@/components/settings/CustomHeaderSheet";
import { Colors } from "@/constants/Colors";
import { HEADER_ROW_HEIGHT } from "@/constants/Header";
import { QUICK_CONNECT_BROWSER_REOPEN_DELAY_MS } from "@/constants/QuickConnect";
import { useLoginLink } from "@/hooks/useLoginLink";
import { useGlobalModal } from "@/providers/GlobalModalProvider";
import {
  apiAtom,
  pendingAccountSaveAtom,
  useJellyfin,
  userAtom,
} from "@/providers/JellyfinProvider";
import { type CustomHeader, typedHeaders } from "@/utils/customHeaders";
import { expectedErrorMessage } from "@/utils/errors";
import {
  type CheckedServer,
  checkJellyfinServer,
  HeaderNotSentError,
  HttpNotTriedError,
  RedirectedElsewhereError,
  ServerTooOldError,
} from "@/utils/jellyfin/checkServer";
import { quickConnectPairingUrl } from "@/utils/quickConnectPairing";
import type { SavedServer } from "@/utils/secureCredentials";

// TV has no browser; its login shows a QR code for the same page instead.
const WebBrowser = !Platform.isTV ? require("expo-web-browser") : null;

// Resolves once the browser is gone, true when the user closed it. Android
// answers "opened" right away, so there the app coming back to the front
// stands in for the close, as in expo-web-browser's own auth session. The
// signal drops that wait when the login screen goes away.
const browserClosedByUser = async (
  url: string,
  signal: AbortSignal,
): Promise<boolean> => {
  if (Platform.OS !== "android") {
    const { type } = await WebBrowser.openBrowserAsync(url);
    return type === "cancel";
  }
  // Subscribed before the browser opens, so the trip away is never missed.
  let left = false;
  let subscription!: NativeEventSubscription;
  const back = new Promise<void>((resolve) => {
    subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") left = true;
      else if (left) resolve();
    });
  });
  const stop = () => subscription.remove();
  signal.addEventListener("abort", stop);
  try {
    await WebBrowser.openBrowserAsync(url);
    await back;
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
  }
  return true;
};

export const Login: React.FC = () => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const navigation = useNavigation();
  const {
    setServer,
    login,
    removeServer,
    initiateQuickConnect,
    isQuickConnectApproved,
    quickConnectStatus,
    stopQuickConnectPolling,
    loginWithSavedCredential,
    loginWithPassword,
  } = useJellyfin();
  const setPendingAccountSave = useSetAtom(pendingAccountSaveAtom);

  const [loadingServerCheck, setLoadingServerCheck] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [serverURL, setServerURL] = useState<string>("");
  const [serverName, setServerName] = useState<string>("");
  const [credentials, setCredentials] = useState<{
    username: string;
    password: string;
  }>({
    username: "",
    password: "",
  });

  // Custom proxy auth headers entered before connecting. Passing `undefined`
  // keeps whatever is already saved for the server (see checkJellyfinServer),
  // so half-filled rows — a preset added but not typed into — can never
  // overwrite a saved server's working headers. Clearing them is done from
  // Settings → Network.
  const [pendingHeaders, setPendingHeaders] = useState<CustomHeader[]>([]);
  const connectHeaders = typedHeaders(pendingHeaders);

  const { showModal, hideModal, isVisible: sheetVisible } = useGlobalModal();
  // A sheet opened before a link still writes its rows as it closes, once the
  // link has cleared them.
  const headerDraftRef = useRef(0);
  const openHeaderSheet = useCallback(() => {
    const draft = headerDraftRef.current;
    showModal(
      <CustomHeaderSheet
        initialHeaders={pendingHeaders}
        onChange={(headers) => {
          if (draft === headerDraftRef.current) setPendingHeaders(headers);
        }}
        onClose={hideModal}
      />,
    );
  }, [pendingHeaders, showModal, hideModal]);

  // Quick Connect code shown in the in-app sheet while polling for authorization
  const [quickConnectCode, setQuickConnectCode] = useState<string | null>(null);
  // Tracks an in-flight Quick Connect attempt (code issued, provider polling).
  const [quickConnectActive, setQuickConnectActive] = useState(false);

  // Close the code sheet as soon as the session is authorized — the native
  // Alert used before had no programmatic dismiss and stayed open after login.
  // Same for the browser it was approved in. Only iOS can close one, and it
  // rejects when none is open, as after a password login.
  useEffect(() => {
    if (!user) return;
    setQuickConnectCode(null);
    WebBrowser?.dismissBrowser()?.catch(() => {});
  }, [user]);

  // Stop Quick Connect polling when leaving the login page (parity with TVLogin)
  useEffect(() => {
    return () => {
      stopQuickConnectPolling();
    };
  }, [stopQuickConnectPolling]);

  // Going back to server selection keeps this component mounted (same screen,
  // different state), so the unmount cleanup above doesn't run. Without this a
  // code authorized after leaving would silently log the user in later.
  useEffect(() => {
    if (!api?.basePath) {
      stopQuickConnectPolling();
      setQuickConnectCode(null);
      setQuickConnectActive(false);
    }
  }, [api?.basePath, stopQuickConnectPolling]);

  // Save account state — only the intent lives here; the protection picker is
  // the global PendingAccountSaveModal, shown after the login succeeds.
  const [saveAccount, setSaveAccount] = useState(false);

  useEffect(() => {
    if (quickConnectStatus === "expired" || quickConnectStatus === "disabled") {
      setQuickConnectActive(false);
    }
  }, [quickConnectStatus]);

  // A Quick Connect login with "save account" on flags the post-login save:
  // the protection picker shows globally once the session exists (this screen
  // unmounts on login, so it can't host the modal).
  useEffect(() => {
    if (user) {
      if (quickConnectActive && saveAccount) {
        setPendingAccountSave({ serverName });
      }
      setQuickConnectActive(false);
    }
  }, [user]);

  // Only the latest server choice counts: a check still running when the
  // user picks another server, or goes back to change it, is dropped.
  const connectAttemptRef = useRef(0);
  const dropPendingConnect = () => {
    connectAttemptRef.current++;
    setLoadingServerCheck(false);
  };

  // A user signed in, another way than the link, has the server they signed
  // in to: a check finishing later would select another one without their
  // token. The same once the screen is gone. Dropped as a sign-in starts too
  // (see the sign-in handlers): one landing during it selects another server,
  // and the provider then refuses the sign-in.
  useEffect(() => {
    if (user) dropPendingConnect();
  }, [user]);
  useEffect(
    () => () => {
      connectAttemptRef.current++;
    },
    [],
  );

  useEffect(() => {
    navigation.setOptions({
      title: serverName,
      headerLeft: () =>
        api?.basePath ? (
          <HeaderButton
            placement='left'
            variant='text'
            onPress={() => {
              dropPendingConnect();
              removeServer();
            }}
            style={{ flexDirection: "row", gap: 4 }}
          >
            <HeaderIcon
              name='back'
              tintColor={Colors.primaryLightRGB}
              size={18}
            />
            <Text className='text-purple-400'>{t("login.change_server")}</Text>
          </HeaderButton>
        ) : null,
    });
  }, [serverName, navigation, api?.basePath]);

  const handleLogin = async () => {
    Keyboard.dismiss();

    // The button is already disabled without a username.
    if (!credentials.username.trim()) return;

    const ok = await performLogin(credentials.username, credentials.password);
    // The protection picker shows AFTER a successful login (global modal) —
    // never for a failed one.
    if (ok && saveAccount) {
      setPendingAccountSave({ serverName });
    }
  };

  const performLogin = async (
    username: string,
    password: string,
  ): Promise<boolean> => {
    dropPendingConnect();
    setLoading(true);
    try {
      await login(username, password, serverName);
      return true;
    } catch (error) {
      if (error instanceof Error) {
        Alert.alert(t("login.connection_failed"), error.message);
      } else {
        Alert.alert(
          t("login.connection_failed"),
          t("login.an_unexpected_error_occurred"),
        );
      }
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleQuickLoginWithSavedCredential = async (
    serverUrl: string,
    userId: string,
  ) => {
    dropPendingConnect();
    await loginWithSavedCredential(serverUrl, userId);
  };

  const handlePasswordLogin = async (
    serverUrl: string,
    username: string,
    password: string,
  ) => {
    dropPendingConnect();
    await loginWithPassword(serverUrl, username, password);
  };

  const handleAddAccount = (server: SavedServer) => {
    dropPendingConnect();
    setServer({ address: server.address });
    if (server.name) {
      setServerName(server.name);
    }
  };

  /**
   * Connects to the server at `url` once it answers. Resolves to the server
   * it selected, or undefined when it did not answer or a later choice took
   * its place.
   */
  const handleConnect = useCallback(
    async (
      url: string,
      headers?: CustomHeader[],
      typedFirst?: boolean,
    ): Promise<CheckedServer | undefined> => {
      const attempt = ++connectAttemptRef.current;
      const isCurrent = () => attempt === connectAttemptRef.current;
      setLoadingServerCheck(true);
      try {
        const result = await checkJellyfinServer(
          url.trim().replace(/\/$/, ""),
          headers,
          undefined,
          { isWanted: isCurrent, typedFirst },
        );
        if (!isCurrent()) return;
        if (!result) {
          Alert.alert(
            t("login.connection_failed"),
            t("login.could_not_connect_to_server"),
          );
          return;
        }
        setServerName(result.name);
        await setServer({ address: result.url });
        // A later choice may have been made meanwhile.
        return isCurrent() ? result : undefined;
      } catch (e) {
        if (!isCurrent()) return;
        if (e instanceof ServerTooOldError) {
          Alert.alert(
            t("login.too_old_server_text"),
            t("login.too_old_server_description"),
          );
        } else if (e instanceof HttpNotTriedError) {
          Alert.alert(
            t("login.connection_failed"),
            t("login.https_answered_http_not_tried"),
          );
        } else if (e instanceof HeaderNotSentError) {
          Alert.alert(
            t("login.connection_failed"),
            t("custom_headers.not_sent", { name: e.header }),
          );
        } else if (e instanceof RedirectedElsewhereError) {
          Alert.alert(
            t("login.connection_failed"),
            t("login.address_redirects_elsewhere", { address: e.address }),
          );
        }
      } finally {
        if (isCurrent()) setLoadingServerCheck(false);
      }
    },
    [setServer],
  );

  // A login link connects as the Connect button does. The server selected
  // before it is left first: its sign-in form would hide the check's progress,
  // and take what the user types for the link's server. The address and the
  // credentials go in their fields, to correct when nothing answers.
  useLoginLink({
    connect: ({ server, username, password }) => {
      removeServer();
      setServerURL(server);
      // Typed for the address the link replaces.
      headerDraftRef.current++;
      setPendingHeaders([]);
      if (sheetVisible) hideModal();
      setCredentials({ username: username ?? "", password: password ?? "" });
      return handleConnect(server, undefined, true);
    },
    signIn: performLogin,
  });

  // One start at a time, and only the latest counts, as on TV: closing the
  // sheet while a new code is on its way leaves that start behind.
  const startingRef = useRef(false);
  const startRef = useRef(0);

  // Once the login screen is gone, the browser must not open over the next one.
  const leftRef = useRef(new AbortController());
  useEffect(() => {
    const left = new AbortController();
    leftRef.current = left;
    return () => left.abort();
  }, []);

  // The browser flow reads the status after awaits, so it needs the latest one.
  const quickConnectStatusRef = useRef(quickConnectStatus);
  quickConnectStatusRef.current = quickConnectStatus;
  // Only the latest start may open the browser, and only while its code waits.
  const stillWaiting = (start: number) =>
    !leftRef.current.signal.aborted &&
    start === startRef.current &&
    quickConnectStatusRef.current === "waiting";

  // Approve the code on the server's own web page, so whatever it signs in
  // with (password, SSO, passkeys) works without the app knowing about it.
  const approveInBrowser = async (
    code: string,
    start: number,
    reopen = true,
  ) => {
    const left = leftRef.current.signal;
    if (!api?.basePath || left.aborted) return;
    const url = quickConnectPairingUrl(api.basePath, code);
    try {
      if (!(await browserClosedByUser(url, left))) return;
    } catch {
      toast.error(t("custom_links.could_not_open_link"));
      return;
    }
    // Let iOS finish animating the old browser away, then ask the server
    // instead of trusting the last poll, whose answer may still be on its way:
    // a browser reopened after the approval is one Android can't close.
    await new Promise((resolve) =>
      setTimeout(resolve, QUICK_CONNECT_BROWSER_REOPEN_DELAY_MS),
    );
    const approved = await isQuickConnectApproved();
    if (approved || !stillWaiting(start)) return;
    // SSO plugins land on the home page after signing in, so the code page is
    // gone by the time the browser is closed: it opens once more on its own,
    // signed in by now. After that, or when the server can't say, the user
    // decides, so it never loops.
    if (reopen && approved === false)
      return approveInBrowser(code, start, false);
    toast.info(t("login.browser_not_finished"), {
      action: {
        label: t("common.continue"),
        onClick: () => {
          if (stillWaiting(start)) void approveInBrowser(code, start, false);
        },
      },
    });
  };

  // "code" shows the code for another device, "browser" approves it here.
  const handleQuickConnect = async (via: "code" | "browser" = "code") => {
    if (startingRef.current) return;
    startingRef.current = true;
    const start = ++startRef.current;
    try {
      const code = await initiateQuickConnect();
      // Nobody sees a code asked for from a sheet closed since.
      if (start !== startRef.current) {
        stopQuickConnectPolling();
        return;
      }
      if (code) {
        setQuickConnectActive(true);
        if (via === "browser") await approveInBrowser(code, start);
        else setQuickConnectCode(code);
      }
    } catch (error) {
      if (start !== startRef.current) return;
      // Jellyfin refuses to start one with a 401 while it is turned off.
      Alert.alert(
        t("login.error_title"),
        expectedErrorMessage(
          error,
          axios.isAxiosError(error) && error.response?.status === 401
            ? t("companion_login.error_quick_connect_disabled", {
                server: serverName || api?.basePath,
              })
            : t("login.failed_to_initiate_quick_connect"),
        ),
      );
    } finally {
      startingRef.current = false;
    }
  };

  // Closing a code leaves its polling running, so it can still be approved
  // from another device; closing while a new one is on its way drops that one.
  const closeQuickConnectSheet = () => {
    if (startingRef.current) startRef.current++;
    setQuickConnectCode(null);
  };

  return (
    <SafeAreaView
      style={{
        flex: 1,
        // Android's clear header lies over the form, which cannot scroll.
        paddingTop: Platform.OS === "android" ? HEADER_ROW_HEIGHT : 0,
        paddingBottom: 16,
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        {api?.basePath ? (
          <View className='flex flex-col flex-1 justify-center'>
            <View className='px-4 w-full'>
              <View className='flex flex-col space-y-2'>
                <Text className='text-2xl font-bold -mb-2'>
                  {serverName ? (
                    <>
                      {`${t("login.login_to_title")} `}
                      <Text className='text-purple-400'>{serverName}</Text>
                    </>
                  ) : (
                    t("login.login_title")
                  )}
                </Text>
                <Text className='text-xs text-purple-400'>{api.basePath}</Text>
                <Input
                  testID='login-username'
                  placeholder={t("login.username_placeholder")}
                  onChangeText={(text) =>
                    setCredentials((prev) => ({ ...prev, username: text }))
                  }
                  onEndEditing={(e) => {
                    const newValue = e.nativeEvent.text;
                    if (newValue && newValue !== credentials.username) {
                      setCredentials((prev) => ({
                        ...prev,
                        username: newValue,
                      }));
                    }
                  }}
                  value={credentials.username}
                  keyboardType='default'
                  returnKeyType='done'
                  autoCapitalize='none'
                  autoCorrect={false}
                  textContentType='username'
                  clearButtonMode='while-editing'
                  maxLength={500}
                />

                <Input
                  testID='login-password'
                  placeholder={t("login.password_placeholder")}
                  onChangeText={(text) =>
                    setCredentials((prev) => ({ ...prev, password: text }))
                  }
                  onEndEditing={(e) => {
                    const newValue = e.nativeEvent.text;
                    if (newValue && newValue !== credentials.password) {
                      setCredentials((prev) => ({
                        ...prev,
                        password: newValue,
                      }));
                    }
                  }}
                  value={credentials.password}
                  secureTextEntry
                  keyboardType='default'
                  returnKeyType='done'
                  autoCapitalize='none'
                  textContentType='password'
                  clearButtonMode='while-editing'
                  maxLength={500}
                />
                <TouchableOpacity
                  onPress={() => setSaveAccount(!saveAccount)}
                  className='flex flex-row items-center py-2'
                  activeOpacity={0.7}
                  accessibilityRole='switch'
                  accessibilityLabel={t("save_account.save_for_later")}
                  accessibilityState={{ checked: saveAccount }}
                >
                  <InertSwitch value={saveAccount} />
                  <Text className='ml-3 text-neutral-300'>
                    {t("save_account.save_for_later")}
                  </Text>
                </TouchableOpacity>
                <View className='flex flex-row items-center justify-between'>
                  <Button
                    testID='login-submit'
                    onPress={handleLogin}
                    loading={loading}
                    disabled={!credentials.username.trim()}
                    className='flex-1 mr-2'
                  >
                    {t("login.login_button")}
                  </Button>
                  <TouchableOpacity
                    onPress={() => handleQuickConnect("code")}
                    className='p-2 bg-neutral-900 rounded-xl h-12 w-12 flex items-center justify-center'
                  >
                    <MaterialCommunityIcons
                      name='cellphone-lock'
                      size={24}
                      color='white'
                    />
                  </TouchableOpacity>
                </View>
                {WebBrowser && (
                  <TouchableOpacity
                    onPress={() => handleQuickConnect("browser")}
                    testID='login-browser'
                    className='flex flex-row items-center justify-center py-3 mr-14'
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons
                      name='web'
                      size={18}
                      color={Colors.primaryLightRGB}
                    />
                    <Text className='ml-2 text-purple-400'>
                      {t("login.login_with_browser")}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            <View className='absolute bottom-0 left-0 w-full px-4 mb-2' />
          </View>
        ) : (
          <View className='flex flex-col flex-1 items-center justify-center w-full'>
            <View className='flex flex-col gap-y-2 px-4 w-full -mt-36'>
              <Image
                style={{
                  width: 100,
                  height: 100,
                  marginLeft: -23,
                  marginBottom: -20,
                }}
                source={require("@/assets/images/icon-ios-plain.png")}
              />
              <Text className='text-3xl font-bold'>Streamyfin</Text>
              <Text className='text-neutral-500'>
                {t("server.enter_url_to_jellyfin_server")}
              </Text>
              <Input
                testID='login-server-url'
                aria-label={t("server.server_url")}
                placeholder={t("server.server_url_placeholder")}
                onChangeText={setServerURL}
                value={serverURL}
                keyboardType='url'
                returnKeyType='done'
                autoCapitalize='none'
                textContentType='URL'
                maxLength={500}
              />
              <Button
                testID='login-connect'
                loading={loadingServerCheck}
                disabled={loadingServerCheck}
                onPress={async () => {
                  await handleConnect(serverURL, connectHeaders);
                }}
                className='w-full grow'
              >
                {t("server.connect_button")}
              </Button>

              {/* Servers behind an access gateway need their headers before
                  the very first request, so they are configured here. */}
              <TouchableOpacity
                onPress={openHeaderSheet}
                className='flex flex-row items-center justify-between py-3'
                activeOpacity={0.7}
              >
                <Text className='text-purple-400'>
                  {t("custom_headers.advanced_title")}
                </Text>
                <View className='flex flex-row items-center'>
                  <Text className='text-xs text-neutral-400 mr-1'>
                    {connectHeaders
                      ? t("custom_headers.header_count", {
                          count: connectHeaders.length,
                        })
                      : t("custom_headers.source_none")}
                  </Text>
                  <Ionicons
                    name='chevron-forward'
                    size={18}
                    color={Colors.primaryLightRGB}
                  />
                </View>
              </TouchableOpacity>

              {/* The headers above belong to the URL that was typed with them.
                  A server picked from a list connects with its own saved ones —
                  passing these would overwrite them. */}
              <JellyfinServerDiscovery
                onServerSelect={async (server) => {
                  setServerURL(server.address);
                  if (server.serverName) {
                    setServerName(server.serverName);
                  }
                  await handleConnect(server.address);
                }}
              />
              <PreviousServersList
                onServerSelect={async (s) => {
                  await handleConnect(s.address);
                }}
                onQuickLogin={handleQuickLoginWithSavedCredential}
                onPasswordLogin={handlePasswordLogin}
                onAddAccount={handleAddAccount}
              />
            </View>
          </View>
        )}
      </KeyboardAvoidingView>

      {/* Dismissing only hides the code — polling continues so the login still
          completes if the code is authorized from another device afterwards. */}
      <QuickConnectCodeModal
        serverUrl={api?.basePath || ""}
        code={quickConnectCode}
        status={quickConnectStatus}
        serverName={serverName || api?.basePath || ""}
        onNewCode={() => handleQuickConnect("code")}
        onClose={closeQuickConnectSheet}
      />
    </SafeAreaView>
  );
};
