/**
 * The pages of the "Connections" section, drawn from the settings layout.
 */
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { toast } from "sonner-native";
import { ServerUrlStatusText } from "@/components/common/ServerUrlStatusText";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { useIntegrationHeaders } from "@/hooks/useIntegrationHeaders";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { useServerUrlResolver } from "@/hooks/useServerUrlResolver";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useSettings } from "@/utils/atoms/settings";
import type { IntegrationKey } from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { reachabilityProbe } from "@/utils/serverUrl/probes/reachability";
import { CustomHeaderSelector } from "./CustomHeaderSelector";
import { CustomHeadersSettings } from "./CustomHeadersSettings";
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
 * An integration's address, written as its server answers: the scheme and
 * port that reached it. Typed while the server is down, it is written as
 * typed, without its last slash. What the resolver found shows under the row.
 */
const IntegrationUrlField = ({
  integration,
  onChange,
  ...field
}: TextRowProps & { readonly integration: IntegrationKey }) => {
  // Without the integration's headers, a server behind a gateway answers 403.
  const { resolveOptions } = useIntegrationHeaders(integration);
  const resolver = useServerUrlResolver(reachabilityProbe, resolveOptions);

  const write = async (typed: string) => {
    const raw = typed.trim();
    if (!raw) {
      resolver.reset();
      onChange("");
      return;
    }
    const result = await resolver.resolve(raw);
    // A newer address is being resolved: it writes, not this one.
    if (!result.ok && result.reason === "cancelled") return;
    onChange(result.ok ? result.url : raw.replace(/\/$/, ""));
  };

  return (
    <View>
      <TextRow {...field} keyboardType='url' onChange={write} />
      <ServerUrlStatusText state={resolver} style={styles.status} />
    </View>
  );
};

const StreamystatsUrlField = (props: TextRowProps) => (
  <IntegrationUrlField {...props} integration='streamystats' />
);
const MarlinUrlField = (props: TextRowProps) => (
  <IntegrationUrlField {...props} integration='marlin' />
);

/** Asks the queries of a family again once what they read has changed. */
const useAskAgainWhenChanged = (family: string, read: readonly unknown[]) => {
  const queryClient = useNetworkAwareQueryClient();
  const signature = JSON.stringify(read);
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature) return;
    seen.current = signature;
    queryClient.invalidateQueries({ queryKey: [family] });
  }, [family, signature, queryClient]);
};

/** Back to no Streamystats: Jellyfin answers the searches, its home rows and the watchlists tab go back. */
const DisableStreamystats = () => {
  const { t } = useTranslation();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const locked = pluginSettings?.streamyStatsServerUrl?.locked === true;
  return (
    <ActionRow
      id='streamystats-disable'
      title={t("home.settings.plugins.streamystats.disable_streamystats")}
      destructive
      disabled={locked || !settings.streamyStatsServerUrl}
      onPress={() => {
        updateSettings({
          streamyStatsServerUrl: "",
          searchEngine: "Jellyfin",
          streamyStatsMovieRecommendations: false,
          streamyStatsSeriesRecommendations: false,
          streamyStatsPromotedWatchlists: false,
          hideWatchlistsTab: false,
        });
        toast.success(t("home.settings.plugins.streamystats.toasts.disabled"));
      }}
    />
  );
};

/** Pulls what the Streamyfin plugin sets for every integration. */
const RefreshPluginSettings = () => {
  const { t } = useTranslation();
  const { refreshStreamyfinPluginSettings } = useSettings();
  return (
    <ActionRow
      id='refresh-plugin-settings'
      title={t("home.settings.plugins.streamystats.refresh_from_server")}
      onPress={async () => {
        // Undefined when the plugin could not be read; the refresh logs why.
        const refreshed = await refreshStreamyfinPluginSettings();
        if (refreshed) {
          toast.success(
            t("home.settings.plugins.streamystats.toasts.refreshed"),
          );
        } else {
          toast.error(
            t("home.settings.plugins.streamystats.toasts.refresh_failed"),
          );
        }
      }}
    />
  );
};

export const IntegrationsSettingsPage = ({
  firstGroup,
}: {
  readonly firstGroup?: string;
}) => {
  // Addresses, a key and a password are typed here.
  useDismissKeyboardOnLeave();
  const { t } = useTranslation();
  const { settings } = useSettings();
  useAskAgainWhenChanged("search", [
    settings.searchEngine,
    settings.marlinServerUrl,
    settings.streamyStatsServerUrl,
  ]);
  useAskAgainWhenChanged("streamystats", [
    settings.streamyStatsServerUrl,
    settings.streamyStatsMovieRecommendations,
    settings.streamyStatsSeriesRecommendations,
    settings.streamyStatsPromotedWatchlists,
  ]);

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
      groupPieces={{ seerr: <SeerrSettings /> }}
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
