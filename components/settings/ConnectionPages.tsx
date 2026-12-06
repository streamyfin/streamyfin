/**
 * The pages of the "Connections" section, drawn from the settings layout.
 */
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { apiAtom } from "@/providers/JellyfinProvider";
import { storage } from "@/utils/mmkv";
import { CustomHeadersSettings } from "./CustomHeadersSettings";
import { LocalNetworkSettings } from "./LocalNetworkSettings";
import { InfoRow } from "./rows/InfoRow";
import { RowSeparator } from "./rows/SettingsGroup";
import { SettingsPage } from "./SettingsPage";

/** The address the server was added with, and the one the app reaches it at now. */
const CurrentServer = () => {
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  return (
    <View testID='setting-row-current-server'>
      <InfoRow
        id='remote-url'
        title={t("home.settings.network.remote_url")}
        value={
          storage.getString("serverUrl") ??
          t("home.settings.network.not_configured")
        }
      />
      <RowSeparator />
      <InfoRow
        id='active-url'
        title={t("home.settings.network.active_url")}
        value={api?.basePath ?? t("home.settings.network.not_connected")}
      />
    </View>
  );
};

export const NetworkSettingsPage = () => {
  // The local network's addresses and the headers are typed here.
  useDismissKeyboardOnLeave();
  return (
    <SettingsPage
      page='network'
      pieces={{
        "current-server": <CurrentServer />,
        "custom-headers": (
          <View testID='setting-row-custom-headers'>
            <CustomHeadersSettings />
          </View>
        ),
        "local-network": (
          <View testID='setting-row-local-network'>
            <LocalNetworkSettings />
          </View>
        ),
      }}
    />
  );
};
