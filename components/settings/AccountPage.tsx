/**
 * The account, behind the profile of the settings home, drawn from the
 * layout: who is signed in and where, the token hidden with a way to copy it,
 * Quick Connect, pairing a TV, logging out.
 */
import { requireOptionalNativeModule } from "expo-modules-core";
import { useAtomValue } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { COPIED_TOKEN_LIFETIME_MS } from "@/constants/Privacy";
import { apiAtom, useJellyfin, userAtom } from "@/providers/JellyfinProvider";
import { QuickConnect } from "./QuickConnect";
import { ActionRow } from "./rows/ActionRow";
import { InfoRow } from "./rows/InfoRow";
import { LinkRow } from "./rows/LinkRow";
import { RowSeparator } from "./rows/SettingsGroup";
import { SettingsPage } from "./SettingsPage";

/** Drawn in place of the token, the same whatever it is: no character of it shows. */
const TOKEN_MASK = "••••••••";

const AccountInfo = () => {
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const hasToken = Boolean(api?.accessToken);

  const copyToken = useCallback(async () => {
    // Read at the press and handed to the clipboard only: never drawn, kept or logged.
    const token = api?.accessToken;
    if (!token) return;
    // Builds without the expo-clipboard native module: nothing was copied, say so.
    if (!requireOptionalNativeModule("ExpoClipboard")) {
      toast.error(t("home.settings.user_info.token_copy_failed"));
      return;
    }
    try {
      const Clipboard: typeof import("expo-clipboard") = require("expo-clipboard");
      await Clipboard.setStringAsync(token, {
        // Android 13 and up would draw it in the clipboard preview, and
        // keyboards would offer it in their suggestions.
        android: { isSensitive: true },
        // This iPhone's clipboard drops it by itself. Universal Clipboard still
        // shares it, and nothing says the other devices drop theirs.
        ios: { expiresAt: new Date(Date.now() + COPIED_TOKEN_LIFETIME_MS) },
      });
      toast.success(t("home.settings.user_info.token_copied"));
    } catch {
      // The error is not logged: it could quote what it was handed.
      toast.error(t("home.settings.user_info.token_copy_failed"));
    }
  }, [api, t]);

  return (
    <>
      <InfoRow
        id='user'
        title={t("home.settings.user_info.user")}
        value={user?.Name ?? ""}
      />
      <RowSeparator />
      <InfoRow
        id='server'
        title={t("home.settings.user_info.server")}
        value={api?.basePath ?? ""}
      />
      <RowSeparator />
      <InfoRow
        id='token'
        title={t("home.settings.user_info.token")}
        value={TOKEN_MASK}
        spokenValue={t("home.settings.user_info.token_hidden")}
      />
      <RowSeparator />
      <ActionRow
        id='copy-token'
        title={t("home.settings.user_info.copy_token")}
        disabled={!hasToken}
        onPress={copyToken}
      />
    </>
  );
};

export const AccountSettingsPage = () => {
  const { t } = useTranslation();
  const { logout } = useJellyfin();
  return (
    <SettingsPage
      page='account'
      pieces={{
        "user-info": <AccountInfo />,
        "quick-connect": <QuickConnect />,
        // Quick Connect needs no local network access: every phone gets it.
        "pair-tv": (
          <LinkRow
            id='pair-tv'
            title={t("companion_login.title")}
            description={t("pairing.pair_with_phone_title")}
            href='/(auth)/(tabs)/(more)/companion-login'
          />
        ),
        "log-out": (
          <ActionRow
            id='log-out'
            title={t("home.settings.log_out_button")}
            destructive
            onPress={() => logout()}
          />
        ),
      }}
    />
  );
};
