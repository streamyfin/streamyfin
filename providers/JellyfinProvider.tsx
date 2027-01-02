import "@/augmentations";
import { type Api, Jellyfin } from "@jellyfin/sdk";
import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getAuthenticationApi, getUserApi } from "@jellyfin/sdk/lib/utils/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import axios from "axios";
import { useSegments } from "expo-router";
import { atom, useAtom, useAtomValue } from "jotai";
import type React from "react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import { SIGN_OUT_SESSION_END_TIMEOUT_MS } from "@/constants/Jellyfin";
import {
  PUSH_DEVICE_PATH,
  PUSH_REGISTRATION_TIMEOUT_MS,
} from "@/constants/Notifications";
import useRouter from "@/hooks/useAppRouter";
import { useHeldBackOrigin } from "@/hooks/useHeldBackHeaders";
import {
  type QuickConnectStatus,
  useQuickConnect,
} from "@/hooks/useQuickConnect";
import { clearSeerrStorageData, SeerrApi, useSeerr } from "@/hooks/useSeerr";
import { cancelForServer } from "@/providers/Downloads/door/account";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { releaseLaunchScreen } from "@/utils/atoms/launch";
import {
  effectiveSettingsAtom,
  settingsAtom,
  useSettings,
} from "@/utils/atoms/settings";
import {
  getIntegrationHeaders,
  makeIntegrationHeadersReadableWhileLocked,
  normalizeHttpBaseUrl,
} from "@/utils/customHeaders";
import { getDeviceName, getOrSetDeviceId } from "@/utils/device";
import { markExpectedError } from "@/utils/errors";
import { createApiWithCustomHeaders } from "@/utils/jellyfin/createApi";
import {
  endSessionOnServerAfter,
  holdSignInsUntil,
  proxyHeadersNow,
  queuedSessionEnds,
  sessionEndsSettled,
} from "@/utils/jellyfin/endSession";
import {
  hasLegacyRoutePrefix,
  migrateLegacyServerAddress,
} from "@/utils/jellyfin/legacyServerAddress";
import { endsSession } from "@/utils/jellyfin/sessionExpiry";
import {
  logAndCaptureError,
  writeErrorLog,
  writeInfoLog,
  writeToLog,
} from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { onAppForeground } from "@/utils/onAppForeground";
import { inRegistrationOrder } from "@/utils/pushRegistration";
import {
  type AccountSecurityType,
  accountChangesSettled,
  addAccountToServer,
  addServerToList,
  deleteAccountCredential,
  getAccountCredential,
  getCredentialOrForgetAccount,
  getServerAccounts,
  getUnsentHeaderName,
  hashPIN,
  makeServerHeadersReadableWhileLocked,
  migrateToMultiAccount,
  removeSavedAccount,
  removeServerFromList,
  type ServerCredential,
  saveAccountCredential,
  updateAccountToken,
} from "@/utils/secureCredentials";
import { seerrKeyFor } from "@/utils/seerr/pluginKey";
import { deleteSeerrPassword, saveSeerrPassword } from "@/utils/seerrPassword";
import { signInWithQuickConnect } from "@/utils/seerrQuickConnect";
import {
  holdSeerrSignIn,
  signInToSeerrAtLogin,
  signInToSeerrWithApiKey,
} from "@/utils/seerrSignInAtLogin";
import { stripLegacyRoutePrefix } from "@/utils/serverUrl/legacyRoutePrefix";
import { sameServerAddress } from "@/utils/serverUrl/sameAddress";
import { settledWithin } from "@/utils/settledWithin";
import { store } from "@/utils/store";
import { clearTVDiscoverySafely } from "@/utils/tvDiscovery/sync";
import { APP_VERSION } from "@/utils/version";

interface Server {
  address: string;
}

// Compact wire-level description of a failed request for the in-app log —
// the user-facing alert only shows a translated message, which hides whether
// the failure was DNS, TLS, a timeout or an HTTP status.
const describeRequestError = (error: unknown): string => {
  if (axios.isAxiosError(error)) {
    return [
      error.code,
      error.response ? `HTTP ${error.response.status}` : "no response",
      error.message,
    ]
      .filter(Boolean)
      .join(", ");
  }
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
};

// Re-exported so the many importers of the atoms from here keep working.
export { apiAtom, userAtom };
export const wsAtom = atom<WebSocket | null>(null);
export const cacheVersionAtom = atom<number>(0);
// Set by a login flow that wants the account saved: the protection picker
// shows AFTER the session is authorized (the login screen unmounts on
// success, so the modal lives at the root — see PendingAccountSaveModal).
export const pendingAccountSaveAtom = atom<{ serverName?: string } | null>(
  null,
);

interface LoginOptions {
  saveAccount?: boolean;
  securityType?: AccountSecurityType;
  pinCode?: string;
}

interface JellyfinContextValue {
  setServer: (server: Server) => Promise<void>;
  removeServer: () => void;
  login: (
    username: string,
    password: string,
    serverName?: string,
    options?: LoginOptions,
  ) => Promise<void>;
  saveCurrentAccount: (options?: {
    securityType?: AccountSecurityType;
    pinCode?: string;
    serverName?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  initiateQuickConnect: () => Promise<string | undefined>;
  stopQuickConnectPolling: () => void;
  isQuickConnectApproved: () => Promise<boolean | undefined>;
  quickConnectStatus: QuickConnectStatus;
  loginWithSavedCredential: (
    serverUrl: string,
    userId: string,
  ) => Promise<void>;
  loginWithPassword: (
    serverUrl: string,
    username: string,
    password: string,
  ) => Promise<void>;
  removeSavedCredential: (serverUrl: string, userId: string) => Promise<void>;
  removeSavedServer: (serverUrl: string) => Promise<void>;
  switchServerUrl: (newUrl: string) => void;
}

const JellyfinContext = createContext<JellyfinContextValue | undefined>(
  undefined,
);

/**
 * Whether Seerr is still at the address a sign-in went to. The user it brings
 * back is known by a number of that Seerr, somebody else's on another.
 */
const seerrIsAt = (url: string) =>
  sameServerAddress(store.get(effectiveSettingsAtom).seerrServerUrl, url);

export const JellyfinProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [jellyfin] = useState<Jellyfin | undefined>(() => {
    try {
      const id = getOrSetDeviceId();
      const deviceName = getDeviceName();
      return new Jellyfin({
        clientInfo: { name: "Streamyfin", version: APP_VERSION },
        deviceInfo: {
          name: deviceName,
          id,
        },
      });
    } catch (e) {
      console.error("Failed to initialize Jellyfin synchronously in state:", e);
      return undefined;
    }
  });
  const [deviceId] = useState<string | undefined>(() => {
    try {
      return getOrSetDeviceId();
    } catch {
      return undefined;
    }
  });

  const { t } = useTranslation();

  const [api, setApi] = useAtom(apiAtom);
  const [user, setUser] = useAtom(userAtom);
  const {
    settings,
    pluginSettings,
    setPluginSettings,
    forgetPluginSignIns,
    refreshStreamyfinPluginSettings,
  } = useSettings();
  const { clearAllSeerrData, seerrUser, setSeerrUser } = useSeerr();
  const queryClient = useQueryClient();

  // Passwordless Seerr sign-in, in order of how much it costs the user.
  //
  // Quick Connect first: Seerr asks this Jellyfin server for a code and the app
  // approves it with the token it already holds, so Seerr opens an ordinary
  // session for this account and no secret is stored anywhere. It needs Seerr
  // 3.4.0 and Quick Connect switched on, and declines quietly otherwise.
  //
  // The admin API key second, for the servers where the first cannot run. It
  // resolves the Seerr account via /user/jellyfin/{id}, but every device holds
  // a copy of an admin credential and attribution is a header the client fills
  // in itself, so it is the fallback rather than the design.
  //
  // Either way this covers Quick Connect and OIDC logins to Jellyfin, where no
  // password is ever available. One attempt per server each time an account
  // comes in, so a failing server cannot turn into a retry loop; one more when
  // the custom headers held back from it go at last.
  const seerrAutoConnectAttempt = useRef<string | null>(null);
  // Null until storage loads: until then `settings` holds the defaults, which
  // turn this on and give the plugin's address in place of the user's own.
  const settingsLoaded = useAtomValue(settingsAtom) !== null;
  const autoLoginSeerr = settings?.autoLoginSeerr !== false;
  const seerrApiKey = seerrKeyFor(
    settings?.seerrServerUrl,
    settings?.seerrApiKey,
    pluginSettings,
  );
  const withoutHeaders = useHeldBackOrigin("seerr") !== null;
  // With a key, each request names its user by the number the Seerr gave them,
  // which is somebody else on another. Once Seerr moves, the user signed in to
  // the previous one is signed out, and the effect below asks the new one.
  const signedInAt = useRef<{ url?: string; user?: typeof seerrUser }>({});
  useEffect(() => {
    const url = settings?.seerrServerUrl;
    // Before the settings load the plugin's address stands in for the user's,
    // and around a switch of account the plugin's goes away and comes back.
    if (!settingsLoaded || !url) return;
    const { url: signedInUrl, user } = signedInAt.current;
    if (user !== seerrUser || !signedInUrl) {
      signedInAt.current = { url, user: seerrUser };
      return;
    }
    // Without a key the session's cookie says who asks. The key can come later.
    if (!seerrUser || !seerrApiKey) return;
    if (sameServerAddress(signedInUrl, url)) return;
    clearSeerrStorageData();
    setSeerrUser(undefined);
  }, [
    settingsLoaded,
    settings?.seerrServerUrl,
    seerrApiKey,
    seerrUser,
    setSeerrUser,
  ]);
  // An account switched back to comes in again: leaving it ended its Seerr
  // session. Its own effect, because an account the plugin gives no key stops
  // the one below before it gets to the guard.
  useEffect(() => {
    seerrAutoConnectAttempt.current = null;
  }, [user?.Id]);
  useEffect(() => {
    if (!user?.Id) return;
    if (!settingsLoaded || !autoLoginSeerr) return;
    const serverUrl = settings?.seerrServerUrl;
    // The API-key path. Without a key, the passwordless launch sign-in is
    // SeerrAutoLogin's; gating this on the key keeps the two from both
    // running Quick Connect for the same user and racing to open a session.
    if (!serverUrl || !seerrApiKey || seerrUser) return;
    const attemptKey = `${serverUrl}:${user.Id}${withoutHeaders ? ":without headers" : ""}`;
    if (seerrAutoConnectAttempt.current === attemptKey) return;
    seerrAutoConnectAttempt.current = attemptKey;

    const userId = user.Id;
    // Three round trips is long enough to log out or switch account in, and
    // the Seerr session belongs to whoever approved the code. An attempt that
    // follows takes the place of this one: they would open two sessions.
    const stillCurrent = () =>
      store.get(userAtom)?.Id === userId &&
      seerrIsAt(serverUrl) &&
      seerrAutoConnectAttempt.current === attemptKey;
    const seerr = new SeerrApi(
      serverUrl,
      getIntegrationHeaders("seerr", serverUrl),
      seerrApiKey,
      stillCurrent,
    );
    void signInToSeerrWithApiKey({
      // Quick Connect first when a session api is there — it needs no key. The
      // key stays as the fallback for when it declines or the api is not ready.
      quickConnect: async () =>
        api ? signInWithQuickConnect(seerr, api, stillCurrent) : undefined,
      loginWithApiKey: () => seerr.loginWithApiKey(userId),
      stillCurrent,
      signedIn: setSeerrUser,
    });
  }, [
    api,
    user?.Id,
    settingsLoaded,
    autoLoginSeerr,
    settings?.seerrServerUrl,
    seerrApiKey,
    seerrUser,
    setSeerrUser,
    withoutHeaders,
  ]);

  // --- Session-expiry handling ----------------------------------------------
  // When the server revokes the token (e.g. the device/session is deleted), a
  // 401 can surface from any authenticated request. Without central handling
  // the dead token stays in storage, so every reload re-fires authed calls →
  // 401 spam + uncaught rejections, and the app lingers in a half-authenticated
  // state. A single response interceptor on the authenticated api clears the
  // session on the first 401 so the app drops cleanly to the login screen,
  // except one that only refuses its own request (see endsSession).
  const sessionExpiredRef = useRef(false);
  // Tokens a switch of account ends on purpose: once the end lands, the
  // requests they still had out answer 401, which expires nothing.
  const leftTokensRef = useRef(new Set<string>());
  // Numbers the sign-outs and the accounts picked in the order the user made
  // them, and keeps the number of the last one that went through: a switch
  // that waited for the session it leaves to end gives way to a later one
  // that went through meanwhile, and only to that.
  const accountChangesRef = useRef(0);
  const accountChangeInRef = useRef(0);
  // The token the session runs on, to tell a session that starts from the
  // same one moved to another address.
  const liveTokenRef = useRef<string | undefined>(undefined);

  // Shared teardown for manual logout AND forced session expiry — keeping it
  // in one place prevents the two paths from drifting (a 401 expiry must wipe
  // plugin settings / Seerr state too, or the next login on the same
  // device inherits the previous user's data).
  // Saved credentials are kept so the user can quick-login again.
  const clearSessionState = useCallback(async () => {
    // Read before the wipe below: the Seerr password is filed under the
    // Jellyfin server URL + user id, and both are about to be cleared.
    const jellyfinUrl = storage.getString("serverUrl");
    const jellyfinUserId = store.get(userAtom)?.Id;

    // All synchronous teardown first: if the Seerr cleanup below fails or
    // ends late (user may already be re-authenticating), the session/cache
    // state is already gone.
    storage.remove("token");
    storage.remove("user");
    storage.remove("REACT_QUERY_OFFLINE_CACHE");
    clearTVDiscoverySafely();
    setUser(null);
    setApi(null);
    setPluginSettings(undefined);
    queryClient.clear();

    // Before the first wait: it clears the Seerr data and cuts the requests of
    // whoever is signed in when it runs, and the next account can be in by the
    // time the keychain answers below.
    try {
      await clearAllSeerrData();
    } catch (e) {
      writeErrorLog(
        `Failed to clear Seerr data: ${e instanceof Error ? e.message : e}`,
      );
    }

    // Filed under the account that left, so it can end late.
    if (jellyfinUrl && jellyfinUserId) {
      await deleteSeerrPassword(jellyfinUrl, jellyfinUserId).catch((e) =>
        writeErrorLog(`Failed to clear Seerr password: ${e}`),
      );
    }
  }, [setUser, setApi, setPluginSettings, clearAllSeerrData, queryClient]);

  const handleSessionExpired = useCallback(() => {
    if (sessionExpiredRef.current) return; // run once per session
    sessionExpiredRef.current = true;
    clearSessionState().catch((e) =>
      writeErrorLog(`Session-expiry cleanup failed: ${e?.message ?? e}`),
    );
  }, [clearSessionState]);

  useEffect(() => {
    // Only guard an authenticated session. A pre-auth api (login screen) keeps
    // its own handling — a wrong-password 401 is not a session expiry.
    const token = api?.accessToken;
    if (!api || !token) {
      liveTokenRef.current = undefined;
      return;
    }
    sessionExpiredRef.current = false; // re-arm for this fresh session
    // A saved account switched back to signs in with the token it was left
    // with, which is in use again. Not a move to another address, which
    // rebuilds the api on the token a switch can be leaving.
    if (token !== liveTokenRef.current) leftTokensRef.current.delete(token);
    liveTokenRef.current = token;
    const interceptorId = api.axiosInstance.interceptors.response.use(
      (response) => response,
      (error) => {
        // A request sent before the session was left can come back after the
        // next one is in, through this interceptor still.
        // Nor is a gateway's answer to a header left out an expiry: Home says so.
        if (
          endsSession(error) &&
          !leftTokensRef.current.has(token) &&
          !getUnsentHeaderName(api.basePath)
        ) {
          handleSessionExpired();
        }
        return Promise.reject(error);
      },
    );
    return () => {
      api.axiosInstance.interceptors.response.eject(interceptorId);
    };
  }, [api, handleSessionExpired]);

  const headers = useMemo((): Record<string, string> => {
    if (!deviceId) return {};
    return {
      authorization: `MediaBrowser Client="Streamyfin", Device=${
        Platform.OS === "android" ? "Android" : "iOS"
      }, DeviceId="${deviceId}", Version="${APP_VERSION}"`,
    };
  }, [deviceId]);

  // Called first by whatever signs in, when the server refused it. While a
  // header is left out, a 401 or a 403 comes from its gateway as far as we
  // know, not from Jellyfin: nothing the user typed or saved is to blame.
  const throwIfHeaderNotSent = useCallback(
    (error: unknown, serverUrl: string) => {
      const status = axios.isAxiosError(error) && error.response?.status;
      if (status !== 401 && status !== 403) return;
      const name = getUnsentHeaderName(serverUrl);
      if (name) {
        throw markExpectedError(
          new Error(t("custom_headers.not_sent", { name })),
        );
      }
    },
    [t],
  );

  const {
    initiateQuickConnect: requestQuickConnect,
    stopQuickConnectPolling,
    isQuickConnectApproved,
    quickConnectStatus,
  } = useQuickConnect({
    api: deviceId && jellyfin ? api : null,
    headers,
    onAuthenticated: async ({ AccessToken, User }, sourceApi) => {
      if (!jellyfin) return;
      setUser(User);
      setApi(
        createApiWithCustomHeaders(jellyfin, sourceApi.basePath, AccessToken),
      );
      storage.set("token", AccessToken);
      storage.set("user", JSON.stringify(User));
      // As every other sign-in does: without it the plugin's locks and
      // Seerr address waited for the next return to the foreground.
      await refreshStreamyfinPluginSettings();
    },
  });

  const initiateQuickConnect = useCallback(async () => {
    try {
      return await requestQuickConnect();
    } catch (error) {
      if (api) throwIfHeaderNotSent(error, api.basePath);
      throw error;
    }
  }, [api, requestQuickConnect, throwIfHeaderNotSent]);

  useEffect(() => {
    (async () => {
      await refreshStreamyfinPluginSettings();
    })();
  }, []);

  useEffect(() => {
    store.set(apiAtom, api);
  }, [api]);

  // Refresh plugin settings when the app comes to the foreground. The refresh
  // reads the session when it runs, so the listener is registered once.
  useEffect(
    () => onAppForeground(refreshStreamyfinPluginSettings),
    [refreshStreamyfinPluginSettings],
  );

  const setServerMutation = useMutation({
    mutationFn: async (server: Server) => {
      clearTVDiscoverySafely();
      const apiInstance =
        jellyfin && createApiWithCustomHeaders(jellyfin, server.address);

      if (!apiInstance?.basePath) throw new Error("Failed to connect");

      writeInfoLog(`Server set: ${server.address}`);
      setApi(apiInstance);
      storage.set("serverUrl", server.address);
    },
    onSuccess: async (_, server) => {
      // Add server to the list (will update existing or add new)
      addServerToList(server.address);
    },
    onError: (error) => {
      console.error("Failed to set server:", error);
    },
  });

  const removeServerMutation = useMutation({
    mutationFn: async () => {
      clearTVDiscoverySafely();
      storage.remove("serverUrl");
      setApi(null);
    },
    onError: (error) => {
      console.error("Failed to remove server:", error);
    },
  });

  // Persist the CURRENT session to secure storage — used by the post-login
  // save-account modal (the protection picker shows AFTER a successful
  // login, for both the password and Quick Connect flows).
  const saveCurrentAccount = useCallback(
    async (options?: {
      securityType?: AccountSecurityType;
      pinCode?: string;
      serverName?: string;
    }) => {
      const token = storage.getString("token");
      if (!api?.basePath || !user?.Id || !user.Name || !token) return;
      const securityType = options?.securityType || "none";
      let pinHash: string | undefined;
      if (securityType === "pin") {
        // Never persist a "pin" credential without its hash — it would be
        // impossible to unlock.
        if (!options?.pinCode) throw new Error("PIN code is required");
        pinHash = await hashPIN(options.pinCode);
      }
      await saveAccountCredential({
        serverUrl: api.basePath,
        serverName: options?.serverName || "",
        token,
        userId: user.Id,
        username: user.Name,
        savedAt: Date.now(),
        securityType,
        pinHash,
        primaryImageTag: user.PrimaryImageTag ?? undefined,
      });
    },
    [api?.basePath, user],
  );

  const loginMutation = useMutation({
    mutationFn: async ({
      username,
      password,
      serverName,
      options,
    }: {
      username: string;
      password: string;
      serverName?: string;
      options?: LoginOptions;
    }) => {
      if (!api || !jellyfin) throw new Error("API not initialized");

      // An end still on its way would end this session as well. The user can
      // pick another server meanwhile: signed in anyway, this token would be
      // saved beside that server's address, and the next launch would send it
      // there.
      const selectedServer = storage.getString("serverUrl");
      await sessionEndsSettled(api.basePath);
      if (storage.getString("serverUrl") !== selectedServer) {
        throw markExpectedError(new Error(t("login.server_changed")));
      }

      try {
        writeInfoLog(`Login: authenticating against ${api.basePath}`);
        // Authenticating writes the token into the Api that asked (SDK 1.0),
        // so sign in on an instance of its own: the one apiAtom holds must not
        // change before the new session is published below.
        const loginApi = createApiWithCustomHeaders(jellyfin, api.basePath);
        const auth = await getAuthenticationApi(
          loginApi,
        ).authenticateUserByName({
          authenticateUserByName: { Username: username, Pw: password },
        });

        if (auth.data.AccessToken && auth.data.User) {
          // Checked again: the user can pick another server while this one
          // checks the password too. The session it opened is held by no one
          // then, so it is ended there.
          if (storage.getString("serverUrl") !== selectedServer) {
            endSessionOnServerAfter(Promise.resolve(), {
              jellyfin,
              serverUrl: api.basePath,
              token: auth.data.AccessToken,
              userId: auth.data.User.Id,
            });
            throw markExpectedError(new Error(t("login.server_changed")));
          }

          // Held from before the session is set: SeerrAutoLogin starts as soon
          // as the plugin's Seerr address reaches it, and would open a second
          // Seerr session for the same user. Let go once the sign-in to Seerr
          // below is over, or straight away when there is none.
          const endSeerrSignIn = holdSeerrSignIn(auth.data.User.Id);
          let seerrSignIn: Promise<void> | undefined;
          try {
            // What a previous session signs in with is not this user's. Its
            // other plugin settings stay until the refresh below replaces them.
            forgetPluginSignIns();
            setUser(auth.data.User);
            storage.set("user", JSON.stringify(auth.data.User));
            // Kept rather than only handed to setApi: the token is what makes
            // this client able to speak for the user, and mutating accessToken on
            // the old instance propagates nowhere.
            const authedApi = createApiWithCustomHeaders(
              jellyfin,
              api.basePath,
              auth.data?.AccessToken,
            );
            setApi(authedApi);
            storage.set("token", auth.data?.AccessToken);

            // Save credentials to secure storage if requested
            if (api.basePath && options?.saveAccount) {
              const securityType = options.securityType || "none";
              let pinHash: string | undefined;

              if (securityType === "pin" && options.pinCode) {
                pinHash = await hashPIN(options.pinCode);
              }
              if (securityType === "pin" && !pinHash) {
                // Never persist a "pin" credential without its hash — it would be
                // impossible to unlock. Skip the save rather than failing a login
                // that already succeeded, and tell the user it didn't happen.
                writeErrorLog("Account save skipped: PIN required but missing");
                toast.error(t("save_account.not_saved"));
              } else {
                await saveAccountCredential({
                  serverUrl: api.basePath,
                  serverName: serverName || "",
                  token: auth.data.AccessToken,
                  userId: auth.data.User.Id || "",
                  username,
                  savedAt: Date.now(),
                  securityType,
                  pinHash,
                  primaryImageTag: auth.data.User.PrimaryImageTag ?? undefined,
                });
              }
            }

            const recentPluginSettings =
              await refreshStreamyfinPluginSettings();
            // With a plugin-provided API key the auto-connect effect signs in
            // without a password — don't start a password session here, and
            // don't store the password either. With the automatic sign-in off,
            // by the user or the admin, Seerr is left for them to sign in to.
            if (
              store.get(effectiveSettingsAtom).autoLoginSeerr !== false &&
              recentPluginSettings?.seerrServerUrl?.value &&
              !recentPluginSettings?.seerrApiKey?.value
            ) {
              const jellyfinServerUrl = api.basePath;
              const jellyfinUserId = auth.data.User.Id;
              const seerrUrl = recentPluginSettings.seerrServerUrl.value;
              const stillCurrent = () =>
                store.get(userAtom)?.Id === jellyfinUserId &&
                seerrIsAt(seerrUrl);
              const seerrApi = new SeerrApi(
                seerrUrl,
                getIntegrationHeaders("seerr", seerrUrl),
                undefined,
                stillCurrent,
              );
              // Not awaited: the user is signed in to Jellyfin already, and a
              // Seerr out of reach would hold the login for the platform's
              // request timeout, once per request.
              seerrSignIn = signInToSeerrAtLogin({
                quickConnect: () =>
                  signInWithQuickConnect(seerrApi, authedApi, stillCurrent),
                test: () => seerrApi.test({ quiet: true }),
                login: () => seerrApi.login(username, password),
                stillCurrent,
                signedIn: setSeerrUser,
                // Goes to the platform secure store, never MMKV; users who typed
                // their own URL get nothing stored. Asked again here: the
                // setting can be turned off while Seerr answers. The user's own
                // answer counts too: an admin's lock signs in over it, but does
                // not keep a password they chose not to leave on the device.
                rememberPassword: () => {
                  const autoLogin =
                    store.get(effectiveSettingsAtom).autoLoginSeerr !== false &&
                    store.get(settingsAtom)?.autoLoginSeerr !== false;
                  if (jellyfinServerUrl && jellyfinUserId && autoLogin) {
                    saveSeerrPassword(
                      jellyfinServerUrl,
                      jellyfinUserId,
                      password,
                    ).catch((e) =>
                      writeErrorLog(`Could not store Seerr password: ${e}`),
                    );
                  }
                },
              });
            }
          } finally {
            if (seerrSignIn) void seerrSignIn.finally(endSeerrSignIn);
            else endSeerrSignIn();
          }
        }
      } catch (error) {
        // Wrong credentials and unreachable servers are the user's input and
        // environment, not app defects — log them as WARN locally. Nothing
        // here reaches Sentry directly; unexpected errors rethrown below are
        // reported once by the global mutation handler.
        writeToLog(
          axios.isAxiosError(error) &&
            (!error.response || error.response.status === 401)
            ? "WARN"
            : "ERROR",
          `Login failed against ${api.basePath}: ${describeRequestError(error)}`,
        );
        throwIfHeaderNotSent(error, api.basePath);
        if (axios.isAxiosError(error)) {
          // What's thrown from here is only a translated message for the
          // login form, so it's marked expected to keep it out of Sentry's
          // global mutation handler.
          switch (error.response?.status) {
            case 401:
              throw markExpectedError(
                new Error(t("login.invalid_username_or_password")),
              );
            case 403:
              throw markExpectedError(
                new Error(t("login.user_does_not_have_permission_to_log_in")),
              );
            case 408:
              throw markExpectedError(
                new Error(
                  t(
                    "login.server_is_taking_too_long_to_respond_try_again_later",
                  ),
                ),
              );
            case 429:
              throw markExpectedError(
                new Error(
                  t("login.server_received_too_many_requests_try_again_later"),
                ),
              );
            case 500:
              throw markExpectedError(
                new Error(t("login.there_is_a_server_error")),
              );
            default:
              throw markExpectedError(
                new Error(
                  t(
                    "login.an_unexpected_error_occurred_did_you_enter_the_correct_url",
                  ),
                ),
              );
          }
        }
        throw error;
      }
    },
    onError: (error) => {
      console.error("Login failed:", error);
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      accountChangeInRef.current = ++accountChangesRef.current;
      // Not awaited, so sign out does not wait on the server, but in line behind
      // a registration still on its way, which would otherwise bring the row back.
      if (api) {
        const pushRowDeleted = inRegistrationOrder(() =>
          api.pluginDelete(`${PUSH_DEVICE_PATH}/${deviceId}`, {
            timeout: PUSH_REGISTRATION_TIMEOUT_MS,
          }),
        )
          .then((_r) => writeInfoLog("Deleted expo push token for device"))
          .catch((_e) =>
            writeErrorLog("Failed to delete expo push token for device"),
          );

        // After the push row, whose delete is sent with the token this ends.
        const { basePath, accessToken } = api;
        if (jellyfin && accessToken) {
          // As at a switch: its late 401s must not sign out the next account.
          leftTokensRef.current.add(accessToken);
          endSessionOnServerAfter(pushRowDeleted, {
            jellyfin,
            serverUrl: basePath,
            token: accessToken,
            userId: user?.Id,
          });
        }
      }

      await clearSessionState();
    },
    onError: (error) => {
      console.error("Logout failed:", error);
    },
  });

  /**
   * Ends on the server the session a switch of account leaves, as a sign-out
   * does, once the next account is known to sign in. Waited for before the
   * next account goes live: the server ends every session of the device with
   * it, and would cut the next account's connection once it is open.
   *
   * Then puts the next account live through `goLive`, in the same step as the
   * last check: two switches back from the wait together would otherwise each
   * check before the other is live.
   *
   * False when a sign-out or an account picked after this one went through
   * during that wait: the switch stops there, or it would undo it.
   */
  const switchSessionTo = useCallback(
    async (
      serverUrl: string,
      nextToken: string,
      change: number,
      goLive: () => void,
    ): Promise<boolean> => {
      for (;;) {
        // Before the end as well: the session it would leave can already be
        // the one the user picked after this one.
        if (accountChangeInRef.current > change) return false;
        const current = store.get(apiAtom);
        const token = current?.accessToken;
        if (jellyfin && current && token && token !== nextToken) {
          leftTokensRef.current.add(token);
          endSessionOnServerAfter(Promise.resolve(), {
            jellyfin,
            serverUrl: current.basePath,
            token,
            userId: store.get(userAtom)?.Id,
          });
        }
        // With no session to leave as well: an end filed while the sign-in
        // checked its token, a removed account's, would cut the one it opens.
        await sessionEndsSettled(serverUrl);
        if (accountChangeInRef.current > change) return false;
        // An account picked before this one went in during the wait: this
        // one replaces it, so that session ends too, first.
        const live = store.get(apiAtom)?.accessToken;
        if (live && live !== nextToken && !leftTokensRef.current.has(live)) {
          continue;
        }
        accountChangeInRef.current = change;
        // The same account can come back in, which the reset by user id does
        // not see, and going live ends its Seerr session or sign-in too.
        seerrAutoConnectAttempt.current = null;
        goLive();
        return true;
      }
    },
    [jellyfin],
  );

  const loginWithSavedCredentialMutation = useMutation({
    mutationFn: async ({
      serverUrl: savedServerUrl,
      userId,
    }: {
      serverUrl: string;
      userId: string;
    }) => {
      if (!jellyfin) throw new Error("Jellyfin not initialized");
      const change = ++accountChangesRef.current;

      // An end still on its way would end this session as well. Waited for
      // before the move below, which takes the custom headers the end goes
      // out with to the new address.
      await sessionEndsSettled(savedServerUrl);

      // A server saved under /emby or /mediabrowser moves to its root address
      // first, while the saved one still answers and can vouch for it: once
      // the server is on Jellyfin 12 it answers nothing, and the sign-in
      // fails as if the server were gone.
      const serverUrl =
        (await migrateLegacyServerAddress(savedServerUrl)) ?? savedServerUrl;

      const credential = await getCredentialOrForgetAccount(serverUrl, userId);
      if (!credential) {
        // Nothing to sign in with, and nothing the app got wrong on this
        // attempt: the user is told to sign in again, as for a rejected token.
        throw markExpectedError(new Error(t("server.session_expired")));
      }

      // And once moved, on both addresses: a sign-out during the move files
      // its end under the one as saved.
      await Promise.all([
        sessionEndsSettled(savedServerUrl),
        sessionEndsSettled(serverUrl),
      ]);

      // Create API instance with saved token
      const apiInstance = createApiWithCustomHeaders(
        jellyfin,
        serverUrl,
        credential.token,
      );
      if (!apiInstance) {
        throw new Error("Failed to create API instance");
      }

      // Validate token by fetching current user
      try {
        const response = await getUserApi(apiInstance).getCurrentUser();

        const wentLive = await switchSessionTo(
          serverUrl,
          credential.token,
          change,
          () => {
            // Clear React Query cache to prevent data from previous account lingering
            queryClient.clear();
            storage.remove("REACT_QUERY_OFFLINE_CACHE");
            // Nor what it signs in with: its plugin keys and Seerr address. Its
            // other plugin settings stay until the refresh below replaces them in
            // one write: cleared now, a tab they turn on would go and come back,
            // which takes the app down on Apple TV.
            forgetPluginSignIns();
            // Nor its Seerr session, as a sign-out does. Not awaited: what it
            // clears is gone before it returns, and waiting would let a sign-in of
            // the previous account finish while it is still the one signed in, and
            // hand its session over again.
            clearAllSeerrData().catch((e) =>
              writeErrorLog(
                `Failed to clear Seerr data: ${e instanceof Error ? e.message : e}`,
              ),
            );

            // Token is valid, update state
            setApi(apiInstance);
            setUser(response.data);
            storage.set("serverUrl", serverUrl);
            storage.set("token", credential.token);
            storage.set("user", JSON.stringify(response.data));
          },
        );
        // Given way to a sign-out or a later pick: its saved token stays.
        if (!wentLive) return;

        // Update account info (in case user changed their avatar)
        if (response.data.PrimaryImageTag !== credential.primaryImageTag) {
          addAccountToServer(serverUrl, credential.serverName, {
            userId: credential.userId,
            username: credential.username,
            securityType: credential.securityType,
            savedAt: credential.savedAt,
            primaryImageTag: response.data.PrimaryImageTag ?? undefined,
          });
        }

        // Replaces the previous account's plugin settings, or drops them when
        // the server does not answer.
        await refreshStreamyfinPluginSettings();
      } catch (error) {
        // Check for axios error
        if (axios.isAxiosError(error)) {
          // Token is invalid/expired - remove it
          if (
            error.response?.status === 401 ||
            error.response?.status === 403
          ) {
            // The token is kept until the header is corrected.
            throwIfHeaderNotSent(error, serverUrl);
            await deleteAccountCredential(serverUrl, userId);
            throw markExpectedError(new Error(t("server.session_expired")));
          }

          // Network error - server not reachable (no response means server didn't respond)
          if (!error.response) {
            throw markExpectedError(new Error(t("home.server_unreachable")));
          }
        }

        // Check for network error by message pattern (fallback detection)
        if (
          error instanceof Error &&
          (error.message.toLowerCase().includes("network") ||
            error.message.toLowerCase().includes("econnrefused") ||
            error.message.toLowerCase().includes("timeout"))
        ) {
          throw markExpectedError(new Error(t("home.server_unreachable")));
        }

        throw error;
      }
    },
    onError: (error) => {
      // Expected, handled case (e.g. revoked token → "Session Expired", or
      // server unreachable): the UI surfaces the message, so warn, don't error.
      console.warn("Quick login failed:", error);
    },
  });

  const loginWithPasswordMutation = useMutation({
    mutationFn: async ({
      serverUrl: savedServerUrl,
      username,
      password,
    }: {
      serverUrl: string;
      username: string;
      password: string;
    }) => {
      if (!jellyfin) throw new Error("Jellyfin not initialized");
      const change = ++accountChangesRef.current;

      // As for a saved token: an end still on its way is waited for before
      // the server moves off a legacy prefix, and after on both addresses.
      await sessionEndsSettled(savedServerUrl);
      const serverUrl =
        (await migrateLegacyServerAddress(savedServerUrl)) ?? savedServerUrl;
      await Promise.all([
        sessionEndsSettled(savedServerUrl),
        sessionEndsSettled(serverUrl),
      ]);

      // Create API instance for the server
      const apiInstance = createApiWithCustomHeaders(jellyfin, serverUrl);
      if (!apiInstance) {
        throw new Error("Failed to create API instance");
      }

      // Authenticate with password
      writeInfoLog(`Login (saved server): authenticating against ${serverUrl}`);
      const auth = await getAuthenticationApi(apiInstance)
        .authenticateUserByName({
          authenticateUserByName: { Username: username, Pw: password },
        })
        .catch((error) => {
          writeToLog(
            axios.isAxiosError(error) &&
              (!error.response || error.response.status === 401)
              ? "WARN"
              : "ERROR",
            `Login (saved server) failed against ${serverUrl}: ${describeRequestError(error)}`,
          );
          throwIfHeaderNotSent(error, serverUrl);
          throw error;
        });

      if (auth.data.AccessToken && auth.data.User) {
        const token = auth.data.AccessToken;
        const user = auth.data.User;
        const wentLive = await switchSessionTo(serverUrl, token, change, () => {
          // Clear React Query cache to prevent data from previous account lingering
          queryClient.clear();
          storage.remove("REACT_QUERY_OFFLINE_CACHE");
          // Nor what it signs in with: its plugin keys and Seerr address. Its
          // other plugin settings stay until the refresh below replaces them in
          // one write: cleared now, a tab they turn on would go and come back,
          // which takes the app down on Apple TV.
          forgetPluginSignIns();
          // Nor its Seerr session, as a sign-out does. Not awaited: what it
          // clears is gone before it returns, and waiting would let a sign-in of
          // the previous account finish while it is still the one signed in, and
          // hand its session over again.
          clearAllSeerrData().catch((e) =>
            writeErrorLog(
              `Failed to clear Seerr data: ${e instanceof Error ? e.message : e}`,
            ),
          );

          setUser(user);
          storage.set("user", JSON.stringify(user));
          setApi(createApiWithCustomHeaders(jellyfin, serverUrl, token));
          storage.set("serverUrl", serverUrl);
          storage.set("token", token);
        });
        if (!wentLive) {
          // The token the password just got would otherwise stay valid,
          // with nothing left to sign out of it.
          endSessionOnServerAfter(Promise.resolve(), {
            jellyfin,
            serverUrl,
            token,
            userId: user.Id,
          });
          return;
        }

        // Update the saved credential with new token and image tag
        await updateAccountToken(
          serverUrl,
          auth.data.User.Id || "",
          auth.data.AccessToken,
          auth.data.User.PrimaryImageTag ?? undefined,
        );

        // Replaces the previous account's plugin settings, or drops them when
        // the server does not answer.
        await refreshStreamyfinPluginSettings();
      }
    },
  });

  /**
   * Ends on the server the session of a saved account the user removes, once
   * it is forgotten: until then the account still signs in with its token,
   * which the end keeps. Not the session running now, which goes on unsaved.
   */
  const endRemovedSessionAfter = useCallback(
    (
      removed: Promise<unknown>,
      serverUrl: string,
      credential: ServerCredential | null,
      headers?: Record<string, string>,
    ) => {
      if (!jellyfin || !credential?.token) return;
      if (credential.token === store.get(apiAtom)?.accessToken) return;

      endSessionOnServerAfter(removed, {
        jellyfin,
        serverUrl,
        token: credential.token,
        userId: credential.userId,
        headers,
      });
    },
    [jellyfin],
  );

  const removeSavedCredentialMutation = useMutation({
    // Same as a removed server below: it happens on the device.
    networkMode: "always",
    mutationFn: async ({
      serverUrl,
      userId,
    }: {
      serverUrl: string;
      userId: string;
    }) => {
      const removal = removeSavedAccount(serverUrl, userId).then(
        (credential) => {
          // With no token to end it by, its session goes on.
          if (!credential) return;
          const savedOn = credential.serverUrl;
          endRemovedSessionAfter(Promise.resolve(), savedOn, credential);
          // The server moved since the page was opened: a sign-in from there
          // asks for the old address, which that end is not filed under.
          if (savedOn !== serverUrl) {
            holdSignInsUntil(
              settledWithin(
                queuedSessionEnds(savedOn),
                SIGN_OUT_SESSION_END_TIMEOUT_MS,
              ),
              serverUrl,
            );
          }
        },
      );
      // From the start: a sign-in let through while the keychain is at it would
      // have its new login removed with the old one, and its session ended. At
      // the root too, where the account is once the server moved there.
      const over = accountChangesSettled();
      for (const address of [serverUrl, stripLegacyRoutePrefix(serverUrl)]) {
        holdSignInsUntil(over, address);
      }
      await removal;
    },
    onError: (error) => {
      console.error("Failed to remove saved credential:", error);
    },
  });

  const removeSavedServerMutation = useMutation({
    // Forgetting it happens on the device; only the end of its sessions needs
    // the network, and nothing waits for that.
    networkMode: "always",
    mutationFn: async (serverUrl: string) => {
      // A keychain that will not hand the tokens over leaves their sessions
      // running, but must not keep the server.
      const credentials = await getServerAccounts(serverUrl).catch(() => []);
      // Read now: they go with the server, and a gateway in front of it
      // refuses the end without them.
      const headers = proxyHeadersNow(serverUrl);
      // Before the server goes: the list has its local address.
      cancelForServer(serverUrl);
      const removed = removeServerFromList(serverUrl);
      for (const credential of credentials) {
        endRemovedSessionAfter(removed, serverUrl, credential, headers);
      }
      await removed;
    },
    onError: (error) => {
      console.error("Failed to remove saved server:", error);
    },
  });

  const switchServerUrl = useCallback(
    (newUrl: string) => {
      if (!jellyfin || !api?.accessToken) return;

      clearTVDiscoverySafely();
      const newApi = createApiWithCustomHeaders(
        jellyfin,
        newUrl,
        api.accessToken,
      );
      setApi(newApi);
      // Note: We don't update storage.set("serverUrl") here
      // because we want to keep the original remote URL as the "primary" URL
    },
    [jellyfin, api?.accessToken],
  );

  // Set when the address the session runs on is replaced under it. The
  // requests in flight at that moment went to the old address, so once every
  // screen has rendered with the new api (their effects run before this one)
  // what is on screen is asked for again.
  const refetchAfterAddressChangeRef = useRef(false);
  useEffect(() => {
    if (!refetchAfterAddressChangeRef.current) return;
    refetchAfterAddressChangeRef.current = false;
    void queryClient.invalidateQueries();
  }, [api, queryClient]);

  const [loaded, setLoaded] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);

  useEffect(() => {
    if (initialLoaded) {
      setLoaded(true);
    }
  }, [initialLoaded]);

  useEffect(() => {
    const initializeJellyfin = async () => {
      try {
        if (!jellyfin) return;

        // Run migration to multi-account format (once)
        await migrateToMultiAccount();
        // After it: both rewrite the saved servers.
        makeServerHeadersReadableWhileLocked();
        makeIntegrationHeadersReadableWhileLocked();

        const token = getTokenFromStorage();
        const serverUrl = getServerUrlFromStorage();
        const storedUser = getUserFromStorage();

        if (serverUrl && token) {
          const apiInstance = createApiWithCustomHeaders(
            jellyfin,
            serverUrl,
            token,
          );
          setApi(apiInstance);

          if (storedUser?.Id) {
            setUser(storedUser);
          }

          // Validate the token and refresh user data in the background. Do NOT
          // await this: the Jellyfin SDK axios instance has no timeout, so when
          // offline this call hangs for the full OS TCP timeout (75-120s) and
          // blocks splash dismissal. The cached storedUser (set above) is enough
          // to render; on success we just refresh it.
          const validateSession = (apiInstance: Api, serverUrl: string) =>
            getUserApi(apiInstance)
              .getCurrentUser()
              .then(async (response) => {
                // The response can resolve long after startup (no axios timeout).
                // If the session changed meanwhile (logout, account switch), drop
                // it instead of repopulating a stale user / its saved account.
                if (getTokenFromStorage() !== token) return;
                setUser(response.data);

                // A session the user did not save stays unsaved: saving it here
                // put it on the account list without protection, and kept its
                // token alive past the sign-out.
                if (storedUser?.Id) {
                  const existingCredential = await getAccountCredential(
                    serverUrl,
                    storedUser.Id,
                  );
                  if (
                    existingCredential &&
                    response.data.PrimaryImageTag !==
                      existingCredential.primaryImageTag
                  ) {
                    // Update image tag if it has changed
                    addAccountToServer(
                      serverUrl,
                      existingCredential.serverName,
                      {
                        userId: existingCredential.userId,
                        username: existingCredential.username,
                        securityType: existingCredential.securityType,
                        savedAt: existingCredential.savedAt,
                        primaryImageTag:
                          response.data.PrimaryImageTag ?? undefined,
                      },
                    );
                  }
                }
              })
              .catch((e) => {
                // Expected, handled case (offline, or a token the server rejects —
                // the UI prompts re-login): warn, don't error. Log only
                // status/message — never the raw error (axios errors carry the
                // request config incl. the Authorization header / token).
                console.warn(
                  "Background user validation failed:",
                  e?.response?.status ?? e?.message ?? "unknown error",
                );
              });

          if (!hasLegacyRoutePrefix(serverUrl)) {
            validateSession(apiInstance, serverUrl);
          } else {
            // An address saved with /emby or /mediabrowser answers nothing
            // once its server is on Jellyfin 12, so the session moves to the
            // root address when that is the same server. Before the
            // validation, which looks the saved account up by address and,
            // refreshing its picture, would list it again under the old one.
            // Not awaited either: it asks the network.
            void migrateLegacyServerAddress(serverUrl, {
              // What proves the root to be this server and not another one
              // behind the same host.
              expectedServerId: storedUser?.ServerId,
            }).then((movedTo) => {
              // Signed out, or into another account, in the meantime.
              if (
                getTokenFromStorage() !== token ||
                getServerUrlFromStorage() !== serverUrl
              ) {
                return;
              }
              if (!movedTo) {
                validateSession(apiInstance, serverUrl);
                return;
              }

              storage.set("serverUrl", movedTo);
              // What the TV home screen was handed points at the old address.
              clearTVDiscoverySafely();
              const movedApi = createApiWithCustomHeaders(
                jellyfin,
                movedTo,
                token,
              );
              // On the home network the app runs on the server's local
              // address, which did not change: only the remote one it goes
              // back to did, and ServerUrlProvider reads that from storage.
              setApi((current) => {
                if (current?.basePath !== serverUrl) return current;
                refetchAfterAddressChangeRef.current = true;
                return movedApi;
              });
              validateSession(movedApi, movedTo);
            });
          }
        }
      } catch (e) {
        // A failure here silently drops the user into an unauthenticated
        // state at launch, so it must be visible in crash reports.
        logAndCaptureError("Jellyfin startup initialization failed", e);
      } finally {
        setInitialLoaded(true);
      }
    };

    initializeJellyfin();
  }, [jellyfin]);

  const contextValue = useMemo<JellyfinContextValue>(
    () => ({
      // A deep link hands the address over exactly as typed, trailing slash
      // included, while the SDK strips one off `api.basePath`. Every later read
      // keys on the spelling stored here, so store the canonical one.
      setServer: (server) =>
        setServerMutation.mutateAsync({
          ...server,
          address: normalizeHttpBaseUrl(server.address),
        }),
      removeServer: () => removeServerMutation.mutateAsync(),
      login: (username, password, serverName, options) =>
        loginMutation.mutateAsync({ username, password, serverName, options }),
      saveCurrentAccount,
      logout: () => logoutMutation.mutateAsync(),
      initiateQuickConnect,
      stopQuickConnectPolling,
      isQuickConnectApproved,
      quickConnectStatus,
      loginWithSavedCredential: (serverUrl, userId) =>
        loginWithSavedCredentialMutation.mutateAsync({ serverUrl, userId }),
      loginWithPassword: (serverUrl, username, password) =>
        loginWithPasswordMutation.mutateAsync({
          serverUrl,
          username,
          password,
        }),
      removeSavedCredential: (serverUrl, userId) =>
        removeSavedCredentialMutation.mutateAsync({ serverUrl, userId }),
      removeSavedServer: (serverUrl) =>
        removeSavedServerMutation.mutateAsync(serverUrl),
      switchServerUrl,
    }),
    [
      setServerMutation.mutateAsync,
      removeServerMutation.mutateAsync,
      loginMutation.mutateAsync,
      saveCurrentAccount,
      logoutMutation.mutateAsync,
      initiateQuickConnect,
      stopQuickConnectPolling,
      isQuickConnectApproved,
      quickConnectStatus,
      loginWithSavedCredentialMutation.mutateAsync,
      loginWithPasswordMutation.mutateAsync,
      removeSavedCredentialMutation.mutateAsync,
      removeSavedServerMutation.mutateAsync,
      switchServerUrl,
    ],
  );

  return (
    <JellyfinContext.Provider value={contextValue}>
      {/* useSegments subscribes to the route. Inside this provider, every
          navigation would re-render it and break the memoized contextValue
          for every useJellyfin() consumer. */}
      <ProtectedRoute user={user} loaded={loaded} />
      {children}
    </JellyfinContext.Provider>
  );
};

const ProtectedRoute: React.FC<{ user: UserDto | null; loaded: boolean }> = ({
  user,
  loaded,
}) => {
  useProtectedRoute(user, loaded);
  return null;
};

export const useJellyfin = (): JellyfinContextValue => {
  const context = useContext(JellyfinContext);
  if (!context)
    throw new Error("useJellyfin must be used within a JellyfinProvider");
  return context;
};

/**
 * Decides whether the current route matches the sign-in state. Returned by
 * `useProtectedRoute` so the splash screen stays up until any launch redirect
 * has landed on the right screen.
 */
export function redirectForAuth(
  user: UserDto | null,
  segments: readonly string[],
): "/login" | "/(auth)/(tabs)/(home)/" | null {
  const inAuthGroup = segments.length > 1 && segments[0] === "(auth)";
  const isTopShelfLaunchRoute = segments[0] === "topshelf";

  if (!user?.Id && inAuthGroup) {
    return "/login";
  }
  if (user?.Id && !inAuthGroup && !isTopShelfLaunchRoute) {
    return "/(auth)/(tabs)/(home)/";
  }
  return null;
}

function useProtectedRoute(user: UserDto | null, loaded = false) {
  const segments = useSegments() as readonly string[];
  const router = useRouter();
  const splashHiddenRef = useRef(false);

  useEffect(() => {
    // Wait for Expo Router's initial state to resolve. The `/` route matches
    // the tabs index with segments ["(auth)", "(tabs)"].
    if (!loaded || segments.length === 0) return;

    const target = redirectForAuth(user, segments);
    if (target) {
      router.replace(target);
      return;
    }

    // TabsIndexGate renders a redirect in place of the navigator at the tabs index.
    if (!splashHiddenRef.current && segments.at(-1) !== "(tabs)") {
      splashHiddenRef.current = true;
      releaseLaunchScreen();
    }
  }, [user, segments, loaded, router]);
}

export function getTokenFromStorage(): string | null {
  return storage.getString("token") || null;
}

export function getUserFromStorage(): UserDto | null {
  const userStr = storage.getString("user");
  if (userStr) {
    try {
      return JSON.parse(userStr) as UserDto;
    } catch (e) {
      console.error(e);
    }
  }
  return null;
}

export function getServerUrlFromStorage(): string | null {
  return storage.getString("serverUrl") || null;
}
