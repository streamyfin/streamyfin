/**
 * The pages of the "Connections" section, drawn from the settings layout.
 */
import { useAtomValue } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { ServerUrlStatusText } from "@/components/common/ServerUrlStatusText";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import {
  type UrlIntegration,
  useAskIntegrationsAgain,
  useDisableStreamystats,
  useIntegrationAddress,
  useRefreshPluginSettings,
} from "@/hooks/useIntegrationSettings";
import { useSeerrReset } from "@/hooks/useResetSettings";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { IntegrationKey } from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { CustomHeaderSelector } from "./CustomHeaderSelector";
import { CustomHeadersSettings } from "./CustomHeadersSettings";
import { useIsOwnScreen } from "./foundRows";
import { LocalNetworkSettings } from "./LocalNetworkSettings";
import { ActionRow } from "./rows/ActionRow";
import { InfoRow } from "./rows/InfoRow";
import { RowSeparator } from "./rows/SettingsGroup";
import { TextRow, type TextRowProps } from "./rows/TextRow";
import { SeerrSettings } from "./Seerr";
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

/**
 * An integration's address, on the keyboard made for it, with what its server
 * answered under the row.
 */
const IntegrationUrlField = ({
  integration,
  value,
  onChange,
  ...field
}: TextRowProps & { readonly integration: UrlIntegration }) => {
  const address = useIntegrationAddress(integration, { value, onChange });
  return (
    <View>
      <TextRow
        {...field}
        value={address.value}
        keyboardType='url'
        onChange={address.write}
      />
      {address.answer ? (
        <ServerUrlStatusText state={address.answer} style={styles.status} />
      ) : null}
    </View>
  );
};
const StreamystatsUrlField = (props: TextRowProps) => (
  <IntegrationUrlField {...props} integration='streamystats' />
);
const MarlinUrlField = (props: TextRowProps) => (
  <IntegrationUrlField {...props} integration='marlin' />
);

const DisableStreamystats = () => {
  const { t } = useTranslation();
  const { locked, off, disable } = useDisableStreamystats();
  return (
    <ActionRow
      id='streamystats-disable'
      title={t("home.settings.plugins.streamystats.disable_streamystats")}
      destructive
      disabled={locked || off}
      onPress={disable}
    />
  );
};

const RefreshPluginSettings = () => {
  const { t } = useTranslation();
  const refresh = useRefreshPluginSettings();
  return (
    <ActionRow
      id='refresh-plugin-settings'
      title={t("home.settings.plugins.streamystats.refresh_from_server")}
      onPress={refresh}
    />
  );
};

export const IntegrationsSettingsPage = ({
  firstGroup,
}: {
  readonly firstGroup?: string;
}) => {
  const resetSeerr = useSeerrReset();
  // The form keeps the address typed in it: a reset draws it anew.
  const [seerrResets, setSeerrResets] = useState(0);
  // Addresses, a key and a password are typed here.
  useDismissKeyboardOnLeave(useIsOwnScreen());
  const { t } = useTranslation();
  useAskIntegrationsAgain();

  const headersOf = (integration: IntegrationKey) => (
    <View testID={`setting-row-${integration}-headers`}>
      <CustomHeaderSelector
        integrationKey={integration}
        title={t("custom_headers.title")}
        description={t("custom_headers.integration_description")}
      />
    </View>
  );
  const docs = (row: string, title: string, url: string) => (
    <ActionRow id={row} title={title} onPress={() => Linking.openURL(url)} />
  );

  return (
    <SettingsPage
      page='integrations'
      firstGroup={firstGroup}
      groupPieces={{ seerr: <SeerrSettings key={seerrResets} /> }}
      resetSeerr={(seerr) => {
        const passwordGone = resetSeerr(seerr);
        setSeerrResets((count) => count + 1);
        return passwordGone;
      }}
      textFields={{
        streamyStatsServerUrl: StreamystatsUrlField,
        marlinServerUrl: MarlinUrlField,
      }}
      pieces={{
        "streamystats-docs": docs(
          "streamystats-docs",
          t("home.settings.plugins.streamystats.read_more_about_streamystats"),
          "https://github.com/fredrikburmester/streamystats",
        ),
        "streamystats-disable": <DisableStreamystats />,
        "streamystats-headers": headersOf("streamystats"),
        "marlin-docs": docs(
          "marlin-docs",
          t("home.settings.plugins.marlin_search.read_more_about_marlin"),
          "https://github.com/fredrikburmester/marlin-search",
        ),
        "marlin-headers": headersOf("marlin"),
        "refresh-plugin-settings": <RefreshPluginSettings />,
      }}
    />
  );
};

const styles = StyleSheet.create({
  status: { marginHorizontal: 16, marginBottom: 10 },
});
