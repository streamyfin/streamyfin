import { useMutation, useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native-css/components";
import { toast } from "sonner-native";
import { useIntegrationHeaders } from "@/hooks/useIntegrationHeaders";
import { SeerrApi, useSeerr } from "@/hooks/useSeerr";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSettings } from "@/utils/atoms/settings";
import { markExpectedError } from "@/utils/errors";
import { storage } from "@/utils/mmkv";
import { isPluginKey, seerrKeyFor } from "@/utils/seerr/pluginKey";
import { forgetSeerrPassword } from "@/utils/seerrPassword";
import {
  isQuickConnectEnabled,
  seerrPasswordNeeded,
  signInWithQuickConnect,
} from "@/utils/seerrQuickConnect";
import { seerrProbe } from "@/utils/serverUrl/probes/seerr";
import { resolveServerUrl } from "@/utils/serverUrl/resolve";
import { sameServerAddress } from "@/utils/serverUrl/sameAddress";
import { store } from "@/utils/store";
import { Button } from "../Button";
import { Input } from "../common/Input";
import { ServerUrlField } from "../common/ServerUrlField";
import { SettingSwitch } from "../common/SettingSwitch";
import { Text } from "../common/Text";
import { ListGroup } from "../list/ListGroup";
import { ListItem } from "../list/ListItem";
import { CustomHeaderSelector } from "./CustomHeaderSelector";
import { HeldBackHeaders } from "./HeldBackHeaders";

export const SeerrSettings = () => {
  const { seerrUser, setSeerrUser, clearAllSeerrData } = useSeerr();

  const { t } = useTranslation();

  const [user] = useAtom(userAtom);
  const [api] = useAtom(apiAtom);
  const { settings, updateSettings, pluginSettings } = useSettings();
  // Only the server URL is admin-lockable — the password stays editable so
  // the user can still sign in to the admin-pinned Seerr server.
  const urlLocked = pluginSettings?.seerrServerUrl?.locked === true;
  const apiKeyLocked = pluginSettings?.seerrApiKey?.locked === true;

  const [seerrPassword, setSeerrPassword] = useState<string | undefined>(
    undefined,
  );
  const [seerrApiKeyInput, setSeerrApiKeyInput] = useState<string>(
    settings?.seerrApiKey ?? "",
  );

  // The stored key can change after mount (plugin settings load async, and a
  // login rewrites it). Keep the field in sync so what's on screen is always
  // the key that a password login would clear — otherwise a stored key could
  // be wiped invisibly behind an empty-looking input.
  useEffect(() => {
    setSeerrApiKeyInput(settings?.seerrApiKey ?? "");
  }, [settings?.seerrApiKey]);

  const [seerrServerUrl, setSeerrServerUrl] = useState<string>(
    settings?.seerrServerUrl ?? "",
  );
  const [resolvedUrl, setResolvedUrl] = useState<string | undefined>(
    settings?.seerrServerUrl ?? undefined,
  );
  // The plugin can move Seerr after mount: signing in would go to the address
  // left behind. What the user typed since stays.
  const inForce = settings?.seerrServerUrl ?? "";
  const shownInForce = useRef(inForce);
  const pinnedAt = useRef<string | undefined>(undefined);
  useEffect(() => {
    pinnedAt.current = urlLocked ? inForce : undefined;
    const before = shownInForce.current;
    shownInForce.current = inForce;
    if (before === inForce || seerrServerUrl !== before) return;
    setSeerrServerUrl(inForce);
    setResolvedUrl(inForce || undefined);
  }, [inForce, seerrServerUrl, urlLocked]);
  // Kept through the next attempt, unlike the mutation's own error, so the
  // password field does not vanish while that attempt runs.
  const [signInFailed, setSignInFailed] = useState(false);

  // The key signing in here would send, by the address on screen: the plugin's
  // own stays out of the field, and out of the way, for another Seerr.
  const keyInUse = seerrKeyFor(
    urlLocked
      ? (settings?.seerrServerUrl ?? undefined)
      : (resolvedUrl ?? seerrServerUrl),
    apiKeyLocked ? settings?.seerrApiKey : seerrApiKeyInput,
    pluginSettings,
  );
  const keyFromAdmin = apiKeyLocked && keyInUse !== undefined;

  const { resolveOptions, askBeforeTrial } = useIntegrationHeaders("seerr");

  const loginToSeerrMutation = useMutation({
    onMutate: () => user?.Id,
    mutationFn: async () => {
      // Everything thrown in this mutation is a user-facing outcome of what
      // they typed (or didn't) — surfaced by onError's toast, never Sentry.
      if (!user?.Name)
        throw markExpectedError(
          new Error("Missing required information for login"),
        );

      // When the URL is admin-pinned, target that server directly. Otherwise
      // trust resolvedUrl only while it matches the field (the field adopts
      // the canonical URL after a successful resolve); any other input is
      // resolved fresh here, so tapping Login right after editing can never
      // silently target the previous server.
      let finalUrl = "";
      if (urlLocked) {
        finalUrl = settings?.seerrServerUrl ?? "";
      } else if (resolvedUrl && resolvedUrl === seerrServerUrl) {
        finalUrl = resolvedUrl;
      } else if (seerrServerUrl) {
        const resolved = await resolveServerUrl(
          seerrServerUrl,
          seerrProbe,
          resolveOptions,
        );
        if (!resolved.ok)
          throw markExpectedError(new Error("Invalid server url"));
        finalUrl = resolved.url;
      }
      if (!finalUrl) throw markExpectedError(new Error("Missing server url"));

      // An API key signs in via the Seerr account linked to the Jellyfin user
      // — no password involved. Falls back to the classic password login.
      // Asked for the address signed in to, which is only known here.
      const apiKey = seerrKeyFor(
        finalUrl,
        apiKeyLocked ? settings?.seerrApiKey : seerrApiKeyInput,
        pluginSettings,
      );

      const startedFor = user.Id;
      // Nor for a Seerr the plugin has replaced since: the number it knows the
      // user by is somebody else's on the one it pins now.
      const stillCurrent = () =>
        store.get(userAtom)?.Id === startedFor &&
        (!pinnedAt.current || sameServerAddress(pinnedAt.current, finalUrl));
      const seerrTempApi = new SeerrApi(
        finalUrl,
        resolveOptions.headers?.(finalUrl),
        apiKey,
        stillCurrent,
      );
      const testResult = await seerrTempApi.test();
      if (!testResult.isValid)
        throw markExpectedError(new Error("Invalid server url"));

      // Quick Connect before either credential: it needs neither, and when it
      // opens a session there is no reason for a key or a password to be on
      // this device at all.
      if (api) {
        const quickConnected = await signInWithQuickConnect(
          seerrTempApi,
          api,
          stillCurrent,
        );
        if (quickConnected)
          return {
            user: quickConnected,
            url: finalUrl,
            // A key the plugin locked stays the plugin's to manage. One typed
            // here is dropped, because nothing reads it any more.
            apiKey: apiKeyLocked ? apiKey : undefined,
          };
      }

      // Checked on both sides of a credential: for an account that has since
      // been left, it would sign the next user in as the previous one.
      const accountStillHere = () => {
        if (!stillCurrent())
          throw markExpectedError(new Error("Signed-in account changed"));
      };
      accountStillHere();

      if (apiKey) {
        if (!user.Id)
          throw markExpectedError(
            new Error("Missing required information for login"),
          );
        const loggedInUser = await seerrTempApi.loginWithApiKey(user.Id);
        accountStillHere();
        return { user: loggedInUser, url: finalUrl, apiKey };
      }

      // The form did not ask for a password and Quick Connect did not sign
      // in. Seerr hands the password to Jellyfin as a login for the user's
      // own account, so the empty one would be a failed login there, counted
      // towards the account's lockout. Failing here brings the field up
      // instead. Once it is on screen an empty password is sent as typed: a
      // Jellyfin account can have none.
      if (!seerrPassword && !askPassword)
        throw markExpectedError(new Error("Password needed"));

      const loggedInUser = await seerrTempApi.login(
        user.Name,
        seerrPassword || "",
      );
      accountStillHere();
      return { user: loggedInUser, url: finalUrl, apiKey: undefined };
    },
    onSuccess: ({ user: loggedInUser, url, apiKey }) => {
      setSignInFailed(false);
      setSeerrUser(loggedInUser);
      setResolvedUrl(url);
      updateSettings({
        seerrServerUrl: url,
        // The plugin's own applies from the plugin: a copy kept here would
        // outlive it, and pass for the user's.
        seerrApiKey: isPluginKey(apiKey, pluginSettings) ? undefined : apiKey,
      });
    },
    onError: (_error, _variables, startedFor) => {
      // The account that asked has left, and the form is the next one's.
      if (store.get(userAtom)?.Id !== startedFor) return;
      setSignInFailed(true);
      toast.error(t("seerr.failed_to_login"));
    },
    onSettled: () => {
      setSeerrPassword(undefined);
    },
  });

  const signIn = () => {
    const proceed = () => loginToSeerrMutation.mutate();
    // An address the plugin pins is not one the user typed.
    if (urlLocked) proceed();
    else askBeforeTrial({ typed: seerrServerUrl, proceed });
  };

  // Signing in tries Quick Connect first: on a server that has it, neither
  // the password nor the key that stands in for it is read, so the form does
  // not ask for them.
  const { data: quickConnectEnabled } = useQuery({
    queryKey: ["jellyfin", "quickConnectEnabled", api?.basePath],
    queryFn: async () => (api ? isQuickConnectEnabled(api) : false),
    enabled: !!api && !seerrUser,
    staleTime: 5 * 60 * 1000,
  });
  const askPassword = seerrPasswordNeeded(quickConnectEnabled, signInFailed);

  // Turning the automatic sign-in off, or clearing Seerr, leaves no password
  // on the device: the setting alone would.
  const forgetPassword = async () => {
    const jellyfinUrl = storage.getString("serverUrl");
    if (!jellyfinUrl || !user?.Id) return;
    if (await forgetSeerrPassword(jellyfinUrl, user.Id)) return;
    toast.error(t("home.settings.reset.seerr_password_left"));
  };

  const clearData = () => {
    void forgetPassword();
    clearAllSeerrData().finally(() => {
      setSeerrUser(undefined);
      setSeerrPassword(undefined);
      setSeerrApiKeyInput("");
      setSeerrServerUrl("");
      setResolvedUrl(undefined);
    });
  };

  return (
    <View className=''>
      <View>
        {seerrUser ? (
          <>
            <ListGroup>
              <ListItem
                title={t("home.settings.plugins.seerr.total_media_requests")}
                value={seerrUser?.requestCount?.toString()}
              />
              <ListItem
                title={t("home.settings.plugins.seerr.movie_quota_limit")}
                value={
                  seerrUser?.movieQuotaLimit?.toString() ??
                  t("home.settings.plugins.seerr.unlimited")
                }
              />
              <ListItem
                title={t("home.settings.plugins.seerr.movie_quota_days")}
                value={
                  seerrUser?.movieQuotaDays?.toString() ??
                  t("home.settings.plugins.seerr.unlimited")
                }
              />
              <ListItem
                title={t("home.settings.plugins.seerr.tv_quota_limit")}
                value={
                  seerrUser?.tvQuotaLimit?.toString() ??
                  t("home.settings.plugins.seerr.unlimited")
                }
              />
              <ListItem
                title={t("home.settings.plugins.seerr.tv_quota_days")}
                value={
                  seerrUser?.tvQuotaDays?.toString() ??
                  t("home.settings.plugins.seerr.unlimited")
                }
              />
            </ListGroup>

            {/* The plugin's address can change under the session, which stays
                open and is refused without them. */}
            <HeldBackHeaders integrationKey='seerr' />

            {/* Only meaningful when the plugin supplies the URL — that is the
                only case in which the password is stored at all. */}
            {pluginSettings?.seerrServerUrl?.value ? (
              <ListGroup
                className='mt-4'
                title={t("home.settings.plugins.seerr.auto_login_title")}
                description={
                  <Text className='text-xs text-foreground-muted'>
                    {t("home.settings.plugins.seerr.auto_login_description")}
                  </Text>
                }
              >
                <ListItem
                  title={t("home.settings.plugins.seerr.auto_login_title")}
                >
                  <SettingSwitch
                    value={settings?.autoLoginSeerr !== false}
                    onValueChange={(value) => {
                      updateSettings({ autoLoginSeerr: value });
                      if (!value) void forgetPassword();
                    }}
                  />
                </ListItem>
              </ListGroup>
            ) : null}

            <View className='p-4'>
              <Button color='red' onPress={clearData}>
                {t("home.settings.plugins.seerr.reset_seerr_config_button")}
              </Button>
            </View>
          </>
        ) : (
          <View className='flex flex-col rounded-xl overflow-hidden p-4 bg-surface'>
            <View style={{ opacity: urlLocked ? 0.5 : 1 }}>
              <View className='mb-2'>
                <ServerUrlField
                  value={
                    urlLocked
                      ? (settings?.seerrServerUrl ?? "")
                      : seerrServerUrl
                  }
                  onChangeText={(url) => {
                    setSeerrServerUrl(url);
                    // Editing invalidates the previous resolution.
                    setResolvedUrl(undefined);
                  }}
                  onResolved={(url) => setResolvedUrl(url)}
                  probe={seerrProbe}
                  label={t("home.settings.plugins.seerr.server_url")}
                  hint={t("home.settings.plugins.seerr.server_url_hint")}
                  placeholder={t(
                    "home.settings.plugins.seerr.server_url_placeholder",
                  )}
                  editable={!urlLocked && !loginToSeerrMutation.isPending}
                  resolveOptions={resolveOptions}
                  askBeforeTrial={askBeforeTrial}
                />
                {urlLocked && (
                  <Text className='text-xs text-danger-light mt-1'>
                    {t("home.settings.disabled_by_admin")}
                  </Text>
                )}
              </View>
            </View>

            <CustomHeaderSelector
              integrationKey='seerr'
              title={t("custom_headers.title")}
              description={t("custom_headers.integration_description")}
            />
            <View>
              {keyFromAdmin ? (
                <Text className='text-xs text-foreground-muted mb-2'>
                  {t("home.settings.plugins.seerr.api_key_from_admin", {
                    username: user?.Name,
                  })}
                </Text>
              ) : (
                <>
                  {askPassword ? (
                    <>
                      <Text className='font-bold text-foreground mb-2'>
                        {t("home.settings.plugins.seerr.password")}
                      </Text>
                      <Input
                        className='border border-outline'
                        focusable={true}
                        placeholder={t(
                          "home.settings.plugins.seerr.password_placeholder",
                          { username: user?.Name },
                        )}
                        value={seerrPassword}
                        keyboardType='default'
                        secureTextEntry={true}
                        returnKeyType='done'
                        autoCapitalize='none'
                        textContentType='password'
                        onChangeText={setSeerrPassword}
                        editable={!loginToSeerrMutation.isPending}
                      />
                    </>
                  ) : (
                    <Text className='text-xs text-foreground-muted mb-2'>
                      {t("home.settings.plugins.seerr.credentials_not_needed")}
                    </Text>
                  )}
                  {askPassword && !apiKeyLocked && (
                    <>
                      <Text className='font-bold text-foreground mb-2 mt-4'>
                        {t("home.settings.plugins.seerr.api_key")}
                      </Text>
                      <Text className='text-xs text-foreground-muted mb-2'>
                        {t("home.settings.plugins.seerr.api_key_hint")}
                      </Text>
                      <Input
                        className='border border-outline'
                        placeholder={t(
                          "home.settings.plugins.seerr.api_key_placeholder",
                        )}
                        value={keyInUse ? seerrApiKeyInput : ""}
                        keyboardType='default'
                        secureTextEntry={true}
                        returnKeyType='done'
                        autoCapitalize='none'
                        autoCorrect={false}
                        onChangeText={setSeerrApiKeyInput}
                        editable={!loginToSeerrMutation.isPending}
                      />
                    </>
                  )}
                </>
              )}
              <Button
                loading={loginToSeerrMutation.isPending}
                disabled={loginToSeerrMutation.isPending}
                color='purple'
                className='h-12 mt-2'
                onPress={signIn}
              >
                {keyInUse
                  ? t("home.settings.plugins.seerr.connect_button")
                  : t("home.settings.plugins.seerr.login_button")}
              </Button>
            </View>
          </View>
        )}
      </View>
    </View>
  );
};
