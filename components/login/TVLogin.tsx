import { getSystemApi } from "@jellyfin/sdk/lib/utils/api";
import axios from "axios";
import { useNavigation } from "expo-router";
import { t } from "i18next";
import { useAtom, useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { useMMKVString } from "react-native-mmkv";
import { toast } from "sonner-native";
import { Text } from "@/components/common/Text";
import { QUICK_CONNECT_REQUEST_TIMEOUT_MS } from "@/constants/QuickConnect";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useLoginLink } from "@/hooks/useLoginLink";
import { useTVMenuKeyInterception } from "@/hooks/useTVBackPress";
import { apiAtom, useJellyfin, userAtom } from "@/providers/JellyfinProvider";
import { selectedTVServerAtom } from "@/utils/atoms/selectedTVServer";
import type { CustomHeader } from "@/utils/customHeaders";
import { expectedErrorMessage } from "@/utils/errors";
import {
  type CheckedServer,
  checkJellyfinServer,
  HeaderNotSentError,
  HttpNotTriedError,
  RedirectedElsewhereError,
  ServerTooOldError,
} from "@/utils/jellyfin/checkServer";
import { writeErrorLog } from "@/utils/log";
import { scaleSize } from "@/utils/scaleSize";
import {
  type AccountSecurityType,
  getPreviousServers,
  type SavedServer,
  type SavedServerAccount,
  savedServerAddress,
} from "@/utils/secureCredentials";
import {
  isRemovingAccount,
  whileRemovingAccount,
} from "@/utils/tvAccountRemoval";
import { TVAddServerForm } from "./TVAddServerForm";
import { TVAddUserForm } from "./TVAddUserForm";
import { TVPasswordEntryModal } from "./TVPasswordEntryModal";
import { TVPINEntryModal } from "./TVPINEntryModal";
import { TVQRCodeDisplay } from "./TVQRCodeDisplay";
import { TVSaveAccountModal } from "./TVSaveAccountModal";
import { TVServerSelectionScreen } from "./TVServerSelectionScreen";
import { TVUserSelectionScreen } from "./TVUserSelectionScreen";

type TVLoginScreen =
  | "server-selection"
  | "qr-code-display"
  | "loading"
  | "user-selection"
  | "add-server"
  | "add-user";

export const TVLogin: React.FC = () => {
  const typography = useScaledTVTypography();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const navigation = useNavigation();
  const {
    setServer,
    login,
    removeServer,
    initiateQuickConnect,
    quickConnectStatus,
    stopQuickConnectPolling,
    loginWithSavedCredential,
    loginWithPassword,
    saveCurrentAccount,
    removeSavedCredential,
    removeSavedServer,
  } = useJellyfin();

  // Selected server persistence
  const [selectedTVServer, setSelectedTVServer] = useAtom(selectedTVServerAtom);
  const [_previousServers, setPreviousServers] =
    useMMKVString("previousServers");

  // Get current servers list
  const previousServers = useMemo(() => {
    try {
      return JSON.parse(_previousServers || "[]") as SavedServer[];
    } catch {
      return [];
    }
  }, [_previousServers]);

  // Current screen state
  const [currentScreen, setCurrentScreen] =
    useState<TVLoginScreen>("server-selection");
  // No interception on server-selection so that it can go back to home screen on tvOS
  useTVMenuKeyInterception(currentScreen !== "server-selection");

  // Current selected server for user selection screen
  const [currentServer, setCurrentServer] = useState<SavedServer | null>(null);
  const [serverName, setServerName] = useState<string>("");

  // The address a login link asked for, in the server form to correct. Each
  // link gets a form of its own: the same one opened again puts its address
  // back over what was typed since.
  const [linkForm, setLinkForm] = useState({ server: "", key: 0 });

  // Loading states
  const [loadingServerCheck, setLoadingServerCheck] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);

  // Save account state
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [pendingLogin, setPendingLogin] = useState<{
    username: string;
    password: string;
  } | null>(null);

  // PIN/Password entry for saved accounts
  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [selectedAccount, setSelectedAccount] =
    useState<SavedServerAccount | null>(null);

  // Track if any modal is open to disable background focus
  const isAnyModalOpen =
    showSaveModal || pinModalVisible || passwordModalVisible;

  // The Quick Connect code on screen while the server waits for a phone to
  // approve it.
  const [quickConnectCode, setQuickConnectCode] = useState<string | null>(null);
  const [quickConnectServerId, setQuickConnectServerId] = useState<string>();
  const [quickConnectServerIdPending, setQuickConnectServerIdPending] =
    useState(false);
  // The save-account sheet was opened for Quick Connect, not for a password.
  const [quickConnectSaveAsked, setQuickConnectSaveAsked] = useState(false);
  // A start on its way, and the number of the latest one.
  const startingRef = useRef(false);
  const startRef = useRef(0);
  // How to protect the account once the phone has approved the code.
  const [quickConnectSave, setQuickConnectSave] = useState<{
    securityType: AccountSecurityType;
    pinCode?: string;
  } | null>(null);

  // Leaves the Quick Connect start or code behind, so that the next press asks
  // for a new one at once. The protection was chosen for that code, not for
  // whatever sign-in comes next.
  const abandonQuickConnect = () => {
    startRef.current++;
    startingRef.current = false;
    stopQuickConnectPolling();
    setQuickConnectCode(null);
    setQuickConnectServerIdPending(false);
    setQuickConnectSave(null);
  };

  // Refresh servers list helper
  const refreshServers = () => {
    const servers = getPreviousServers();
    setPreviousServers(JSON.stringify(servers));
  };

  // Initialize on mount - check if we have a persisted server
  useEffect(() => {
    if (selectedTVServer) {
      // Find the full server data from previousServers
      const server = previousServers.find(
        (s) => s.address === selectedTVServer.address,
      );
      if (server) {
        setCurrentServer(server);
        setServerName(selectedTVServer.name || "");
        setCurrentScreen("user-selection");
      } else {
        // Server no longer exists, clear persistence
        setSelectedTVServer(null);
      }
    }
  }, []);

  // The session only exists once the phone approves the code, so a Quick
  // Connect sign-in that asked to be saved is saved then.
  // Only a sign-in made from the code screen: the protection was chosen for
  // that code, and a saved account opened later must keep its own.
  useEffect(() => {
    if (!user || !quickConnectSave || currentScreen !== "qr-code-display")
      return;
    saveCurrentAccount({ ...quickConnectSave, serverName }).catch((error) => {
      writeErrorLog(
        `Failed to save the Quick Connect account: ${error?.message ?? error}`,
      );
      toast.error(t("save_account.not_saved"));
    });
    setQuickConnectSave(null);
  }, [user, quickConnectSave, currentScreen, saveCurrentAccount, serverName]);

  // Stop Quick Connect polling when leaving the login page
  useEffect(() => {
    return () => {
      stopQuickConnectPolling();
    };
  }, [stopQuickConnectPolling]);

  // Update header
  useEffect(() => {
    navigation.setOptions({
      headerTitle: serverName,
      headerShown: false,
    });
  }, [serverName, navigation]);

  // Handle connecting to a new server. Resolves to the server it selected, or
  // undefined when it did not answer or a later link took its place.
  const connectAttemptRef = useRef(0);
  const dropPendingConnect = () => {
    connectAttemptRef.current++;
    setLoadingServerCheck(false);
  };

  // A user signed in, another way than the link, has the server they signed
  // in to: a check finishing later would select another one without their
  // token. The same once the screen is gone.
  useEffect(() => {
    if (user) dropPendingConnect();
  }, [user]);
  useEffect(
    () => () => {
      connectAttemptRef.current++;
    },
    [],
  );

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
        // A later link may have come in meanwhile.
        if (!isCurrent()) return;

        // Update server list and get the new server data
        refreshServers();

        // Find or create server entry
        const servers = getPreviousServers();
        const server = servers.find((s) => s.address === result.url);

        if (server) {
          setCurrentServer(server);
          setSelectedTVServer({ address: result.url, name: result.name });
          setCurrentScreen("user-selection");
        }
        return result;
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof ServerTooOldError) {
          Alert.alert(
            t("login.too_old_server_text"),
            t("login.too_old_server_description"),
          );
          return;
        }
        if (error instanceof HttpNotTriedError) {
          Alert.alert(
            t("login.connection_failed"),
            t("login.https_answered_http_not_tried"),
          );
          return;
        }
        if (error instanceof HeaderNotSentError) {
          Alert.alert(
            t("login.connection_failed"),
            t("custom_headers.not_sent", { name: error.header }),
          );
          return;
        }
        if (error instanceof RedirectedElsewhereError) {
          Alert.alert(
            t("login.connection_failed"),
            t("login.address_redirects_elsewhere", { address: error.address }),
          );
          return;
        }
        if (__DEV__) console.error("[TVLogin] Error in handleConnect:", error);
      } finally {
        if (isCurrent()) setLoadingServerCheck(false);
      }
    },
    [setServer, setSelectedTVServer],
  );

  // Handle selecting an existing server
  const handleServerSelect = (server: SavedServer) => {
    setCurrentServer(server);
    setServerName(server.name || "");
    setSelectedTVServer({ address: server.address, name: server.name });
    setCurrentScreen("user-selection");
  };

  // Handle changing server (back from user selection)
  const handleChangeServer = () => {
    abandonQuickConnect();
    setSelectedTVServer(null);
    setCurrentServer(null);
    setServerName("");
    removeServer();
    setCurrentScreen("server-selection");
  };

  // Handle deleting a server
  const handleDeleteServer = async (server: SavedServer) => {
    await removeSavedServer(server.address);
    refreshServers();
    // If we deleted the currently selected server, clear it
    if (selectedTVServer?.address === server.address) {
      setSelectedTVServer(null);
      setCurrentServer(null);
    }
  };

  const openAddUser = (address: string) => {
    // Set the server in JellyfinProvider and go to add-user. Under the address
    // it left, it would be saved again, with no accounts.
    setServer({ address: savedServerAddress(address) });
    setCurrentScreen("add-user");
  };

  // Handle user selection
  const handleUserSelect = async (account: SavedServerAccount) => {
    if (!currentServer) return;
    if (isRemovingAccount(currentServer.address, account.userId)) return;

    switch (account.securityType) {
      case "none":
        setCurrentScreen("loading");
        setLoading(true);
        try {
          await loginWithSavedCredential(currentServer.address, account.userId);
        } catch (error) {
          const errorMessage =
            error instanceof Error
              ? error.message
              : t("server.session_expired");
          const isSessionExpired = errorMessage.includes(
            t("server.session_expired"),
          );
          Alert.alert(
            isSessionExpired
              ? t("server.session_expired")
              : t("login.connection_failed"),
            isSessionExpired ? t("server.please_login_again") : errorMessage,
            [
              {
                text: t("common.ok"),
                onPress: () => setCurrentScreen("user-selection"),
              },
            ],
          );
        } finally {
          setLoading(false);
        }
        break;

      case "pin":
        setSelectedAccount(account);
        setPinModalVisible(true);
        break;

      case "password":
        setSelectedAccount(account);
        setPasswordModalVisible(true);
        break;
    }
  };

  // Handle PIN success
  const handlePinSuccess = async () => {
    setPinModalVisible(false);
    if (currentServer && selectedAccount) {
      setCurrentScreen("loading");
      setLoading(true);
      try {
        await loginWithSavedCredential(
          currentServer.address,
          selectedAccount.userId,
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : t("server.session_expired");
        const isSessionExpired = errorMessage.includes(
          t("server.session_expired"),
        );
        Alert.alert(
          isSessionExpired
            ? t("server.session_expired")
            : t("login.connection_failed"),
          isSessionExpired ? t("server.please_login_again") : errorMessage,
          [
            {
              text: t("common.ok"),
              onPress: () => setCurrentScreen("user-selection"),
            },
          ],
        );
      } finally {
        setLoading(false);
      }
    }
    setSelectedAccount(null);
  };

  // Handle password submit
  const handlePasswordSubmit = async (password: string) => {
    if (currentServer && selectedAccount) {
      setCurrentScreen("loading");
      setLoading(true);
      try {
        await loginWithPassword(
          currentServer.address,
          selectedAccount.username,
          password,
        );
      } catch (error) {
        Alert.alert(
          t("login.connection_failed"),
          expectedErrorMessage(error, t("login.invalid_username_or_password")),
          [
            {
              text: t("common.ok"),
              onPress: () => setCurrentScreen("user-selection"),
            },
          ],
        );
      } finally {
        setLoading(false);
      }
    }
    setPasswordModalVisible(false);
    setSelectedAccount(null);
  };

  // Handle forgot PIN: the saved account goes, the password sign-in opens
  const handleForgotPIN = async () => {
    setSelectedAccount(null);
    setPinModalVisible(false);
    if (!currentServer || !selectedAccount) return;
    const { address } = currentServer;
    openAddUser(address);
    try {
      await whileRemovingAccount(address, selectedAccount.userId, () =>
        removeSavedCredential(address, selectedAccount.userId),
      );
    } catch {
      // Still saved, so it stays among the users. The password still works.
      return;
    }
    refreshServers();
    // The users shown on the way back come from this copy. A server that moved
    // to its root meanwhile is no longer saved under this address.
    setCurrentServer((server) =>
      server?.address === address
        ? (getPreviousServers().find((s) => s.address === address) ?? {
            ...server,
            accounts: server.accounts.filter(
              ({ userId }) => userId !== selectedAccount.userId,
            ),
          })
        : server,
    );
  };

  // Handle login with credentials (from add user form)
  const handleLogin = async (
    username: string,
    password: string,
    saveAccount: boolean,
  ) => {
    if (!currentServer) return;
    setQuickConnectSave(null);

    if (saveAccount) {
      setPendingLogin({ username, password });
      setShowSaveModal(true);
    } else {
      await performLogin(username, password);
    }
  };

  const performLogin = async (
    username: string,
    password: string,
    options?: {
      saveAccount?: boolean;
      securityType?: AccountSecurityType;
      pinCode?: string;
    },
  ) => {
    setLoading(true);
    try {
      await login(username, password, serverName, options);
    } catch (error) {
      if (error instanceof Error) {
        Alert.alert(t("login.connection_failed"), error.message);
      } else {
        Alert.alert(
          t("login.connection_failed"),
          t("login.an_unexpected_error_occurred"),
        );
      }
    } finally {
      setLoading(false);
      setPendingLogin(null);
    }
  };

  // A login link connects as the server form does, and shows on it. Whatever
  // was open for the server selected before is left behind: a password or a
  // code meant for that one must not reach the link's.
  useLoginLink({
    connect: ({ server }) => {
      abandonQuickConnect();
      setQuickConnectSaveAsked(false);
      setShowSaveModal(false);
      setPendingLogin(null);
      setPinModalVisible(false);
      setPasswordModalVisible(false);
      setSelectedAccount(null);
      setCurrentServer(null);
      removeServer();
      setLinkForm(({ key }) => ({ server, key: key + 1 }));
      setCurrentScreen("add-server");
      return handleConnect(server, undefined, true);
    },
    signIn: performLogin,
  });

  const handleSaveAccountConfirm = async (
    securityType: AccountSecurityType,
    pinCode?: string,
  ) => {
    setShowSaveModal(false);

    if (quickConnectSaveAsked) {
      setQuickConnectSaveAsked(false);
      setQuickConnectSave({ securityType, pinCode });
      await startQuickConnect();
      return;
    }

    // Normal login flow
    if (pendingLogin && currentServer) {
      setLoading(true);
      try {
        await login(pendingLogin.username, pendingLogin.password, serverName, {
          saveAccount: true,
          securityType,
          pinCode,
        });
      } catch (error) {
        if (error instanceof Error) {
          Alert.alert(t("login.connection_failed"), error.message);
        } else {
          Alert.alert(
            t("login.connection_failed"),
            t("login.an_unexpected_error_occurred"),
          );
        }
      } finally {
        setLoading(false);
        setPendingLogin(null);
      }
    }
  };

  // Quick Connect: the server hands out a code, the QR screen shows it with
  // the server's id, and the provider polls until a signed-in device approves
  // it.
  const startQuickConnect = async () => {
    // One start at a time, and only the latest counts: going back leaves a
    // start still on its way behind.
    if (startingRef.current) return;
    startingRef.current = true;
    const start = ++startRef.current;
    try {
      const code = await initiateQuickConnect();
      // Left behind, and cancelled then. Stopping here would stop the start
      // that took its place.
      if (start !== startRef.current) return;
      if (!code) {
        setQuickConnectSave(null);
        return;
      }
      setQuickConnectServerId(undefined);
      setQuickConnectServerIdPending(true);
      setQuickConnectCode(code);
      setCurrentScreen("qr-code-display");
      // Best effort: the QR code encodes the id, so the card spins until it
      // is in instead of flashing a QR code that then changes. Without the
      // id the phone only skips its server check.
      if (!api) {
        setQuickConnectServerIdPending(false);
        return;
      }
      void getSystemApi(api)
        .getPublicSystemInfo({ timeout: QUICK_CONNECT_REQUEST_TIMEOUT_MS })
        .then(({ data }) => data?.Id ?? undefined)
        .catch(() => undefined)
        .then((serverId) => {
          if (start !== startRef.current) return;
          setQuickConnectServerId(serverId);
          setQuickConnectServerIdPending(false);
        });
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
      if (start === startRef.current) startingRef.current = false;
    }
  };

  // With "save account" on, the protection is chosen first, as for the
  // password sign-in.
  const handleQuickConnect = async (saveAccount: boolean) => {
    if (saveAccount) {
      setQuickConnectSaveAsked(true);
      setShowSaveModal(true);
      return;
    }
    setQuickConnectSave(null);
    await startQuickConnect();
  };

  // Render current screen
  const renderScreen = () => {
    // If API is connected but we're on server/user selection,
    // it means we need to show add-user form
    if (
      api?.basePath &&
      currentScreen !== "add-user" &&
      currentScreen !== "loading" &&
      currentScreen !== "qr-code-display"
    ) {
      // API is ready, show add-user form
      return (
        <TVAddUserForm
          serverName={serverName}
          serverAddress={api.basePath}
          onLogin={handleLogin}
          onQuickConnect={handleQuickConnect}
          onBack={handleChangeServer}
          loading={loading}
          disabled={isAnyModalOpen}
        />
      );
    }

    switch (currentScreen) {
      case "server-selection":
        return (
          <TVServerSelectionScreen
            onServerSelect={handleServerSelect}
            onAddServer={() => {
              setLinkForm(({ key }) => ({ server: "", key }));
              setCurrentScreen("add-server");
            }}
            onDeleteServer={handleDeleteServer}
            disabled={isAnyModalOpen}
          />
        );

      case "user-selection":
        if (!currentServer) {
          setCurrentScreen("server-selection");
          return null;
        }
        return (
          <TVUserSelectionScreen
            server={currentServer}
            onUserSelect={handleUserSelect}
            onAddUser={() => openAddUser(currentServer.address)}
            onChangeServer={handleChangeServer}
            disabled={isAnyModalOpen || loading}
          />
        );

      case "add-server":
        return (
          <TVAddServerForm
            key={linkForm.key}
            initialServerURL={linkForm.server}
            onConnect={handleConnect}
            onBack={() => {
              // A check still running no longer counts, nor does its link.
              dropPendingConnect();
              setCurrentScreen("server-selection");
            }}
            loading={loadingServerCheck}
            disabled={isAnyModalOpen}
          />
        );

      case "qr-code-display":
        if (!quickConnectCode || !api?.basePath) {
          setCurrentScreen("add-user");
          return null;
        }
        return (
          <TVQRCodeDisplay
            serverUrl={api.basePath}
            code={quickConnectCode}
            serverId={quickConnectServerId}
            qrPending={quickConnectServerIdPending}
            serverName={serverName}
            status={quickConnectStatus}
            onNewCode={() => {
              if (startingRef.current) return;
              stopQuickConnectPolling();
              void startQuickConnect();
            }}
            onBack={() => {
              abandonQuickConnect();
              setCurrentScreen("add-user");
            }}
          />
        );

      case "loading":
        return (
          <View
            style={{
              flex: 1,
              backgroundColor: "#000000",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Text
              style={{
                fontSize: typography.heading,
                fontWeight: "bold",
                color: "#FFFFFF",
                marginBottom: scaleSize(12),
              }}
            >
              {t("pairing.logging_in")}
            </Text>
            <Text
              style={{
                fontSize: typography.callout,
                color: "#9CA3AF",
              }}
            >
              {t("pairing.logging_in_description")}
            </Text>
          </View>
        );

      case "add-user":
        return (
          <TVAddUserForm
            serverName={serverName}
            serverAddress={currentServer?.address || api?.basePath || ""}
            onLogin={handleLogin}
            onQuickConnect={handleQuickConnect}
            onBack={() => {
              abandonQuickConnect();
              removeServer();
              setCurrentScreen("user-selection");
            }}
            loading={loading}
            disabled={isAnyModalOpen}
          />
        );

      default:
        return null;
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: "#000000" }}>
      <View style={{ flex: 1 }}>{renderScreen()}</View>

      {/* Save Account Modal */}
      <TVSaveAccountModal
        visible={showSaveModal}
        onClose={() => {
          setShowSaveModal(false);
          setPendingLogin(null);
          setQuickConnectSaveAsked(false);
        }}
        onSave={handleSaveAccountConfirm}
        username={
          quickConnectSaveAsked
            ? t("pairing.account_that_approves")
            : pendingLogin?.username || ""
        }
        allowPassword={!quickConnectSaveAsked}
      />

      {/* PIN Entry Modal */}
      <TVPINEntryModal
        visible={pinModalVisible}
        onClose={() => {
          setPinModalVisible(false);
          setSelectedAccount(null);
        }}
        onSuccess={handlePinSuccess}
        onForgotPIN={handleForgotPIN}
        serverUrl={currentServer?.address || ""}
        userId={selectedAccount?.userId || ""}
        username={selectedAccount?.username || ""}
      />

      {/* Password Entry Modal */}
      <TVPasswordEntryModal
        visible={passwordModalVisible}
        onClose={() => {
          setPasswordModalVisible(false);
          setSelectedAccount(null);
        }}
        onSubmit={handlePasswordSubmit}
        username={selectedAccount?.username || ""}
      />
    </View>
  );
};
