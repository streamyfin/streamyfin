/**
 * The pages of the "Connections" section, drawn from the settings layout.
 */
import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { toast } from "sonner-native";
import { ServerUrlStatusText } from "@/components/common/ServerUrlStatusText";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { useIntegrationHeaders } from "@/hooks/useIntegrationHeaders";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { useSeerrReset } from "@/hooks/useResetSettings";
import { useServerUrlResolver } from "@/hooks/useServerUrlResolver";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { addressSavesAtom } from "@/utils/atoms/addressSaves";
import { effectiveSettingsAtom, useSettings } from "@/utils/atoms/settings";
import { accountKeyFor } from "@/utils/audiobooks/storage";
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
import { SettingsPage, useIsOwnScreen } from "./SettingsPage";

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

/** The setting that holds an integration's address, the search engine it is, and the families of queries that read it. */
const URLS = {
  streamystats: {
    key: "streamyStatsServerUrl",
    engine: "Streamystats",
    readers: ["search", "streamystats"],
  },
  marlin: { key: "marlinServerUrl", engine: "Marlin", readers: ["search"] },
} as const;
type UrlIntegration = keyof typeof URLS;

/**
 * An integration's address, written as its server answers: the scheme and
 * port that reached it. Typed while the server is down, it is written as
 * typed, without its last slash. What the resolver found shows under the row.
 * Written once, after the answer, even with the page left by then: the address
 * as typed may lack its scheme, and every query that reads it would run twice.
 */
const IntegrationUrlField = ({
  integration,
  value,
  onChange,
  ...field
}: TextRowProps & { readonly integration: UrlIntegration }) => {
  const store = useStore();
  const queryClient = useNetworkAwareQueryClient();
  // Without the integration's headers, a server behind a gateway answers 403.
  const { resolveOptions } = useIntegrationHeaders(integration);
  const resolver = useServerUrlResolver(
    reachabilityProbe,
    resolveOptions,
    true,
  );
  const { key } = URLS[integration];
  const lastSave = useAtomValue(addressSavesAtom)[key];
  // The address typed, shown until the one that answers replaces it, or until
  // the setting changes under it: Streamystats turned off, a lock, a reset.
  const [resolving, setResolving] = useState<{
    readonly save: symbol;
    readonly typed: string;
    readonly over: string | undefined;
  } | null>(null);
  const overtaken =
    resolving !== null &&
    (resolving.over !== value || resolving.save !== lastSave);
  // The address the last answer is about: a reset can bring another one.
  const [answered, setAnswered] = useState<string>();
  const answersForValue = resolving ? !overtaken : value === answered;
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const writeAddress = (address: string) => {
    onChange(address);
    // The page asks its readers again itself, while it is there.
    if (!left.current) return;
    // Once the screens still mounted have rendered with the address: a query
    // asked again before that reads the one its last render held.
    setTimeout(() => {
      for (const family of URLS[integration].readers) {
        queryClient.invalidateQueries({ queryKey: [family] });
      }
    }, 0);
  };

  const write = async (typed: string) => {
    const save = Symbol(integration);
    store.set(addressSavesAtom, (saves) => ({ ...saves, [key]: save }));
    const raw = typed.trim();
    if (!raw) {
      resolver.reset();
      setResolving(null);
      writeAddress("");
      return;
    }
    // Read from the store, not this render: the page can be gone at the answer.
    const inForce = () => store.get(effectiveSettingsAtom)[key];
    const before = inForce();
    const signedIn = () => accountKeyFor(store.get(userAtom));
    const account = signedIn();
    setResolving({ save, typed, over: value });
    const result = await resolver.resolve(raw);
    // A newer address was saved, here or on the page opened again: it writes.
    // Or a reset dropped this one.
    if (store.get(addressSavesAtom)[key] !== save) return;
    setResolving(null);
    // Another account is in: it did not type this address, which would be sent
    // that account's token.
    if (inForce() !== before || signedIn() !== account) {
      resolver.reset();
      return;
    }
    const address = result.ok ? result.url : raw.replace(/\/$/, "");
    setAnswered(address);
    writeAddress(address);
  };

  return (
    <View>
      <TextRow
        {...field}
        value={resolving && !overtaken ? resolving.typed : value}
        keyboardType='url'
        onChange={write}
      />
      {answersForValue ? (
        <ServerUrlStatusText state={resolver} style={styles.status} />
      ) : null}
    </View>
  );
};

/** Emptied, the address of the engine in use takes the searches back to Jellyfin. */
const SearchEngineUrlField = ({
  integration,
  onChange,
  ...field
}: TextRowProps & { readonly integration: UrlIntegration }) => {
  const store = useStore();
  const { updateSettings } = useSettings();
  return (
    <IntegrationUrlField
      {...field}
      integration={integration}
      onChange={(url) => {
        onChange(url);
        // Read after the write, which a lock on the address refuses.
        const { key, engine } = URLS[integration];
        const inForce = store.get(effectiveSettingsAtom);
        if (!inForce[key] && inForce.searchEngine === engine) {
          updateSettings({ searchEngine: "Jellyfin" });
        }
      }}
    />
  );
};
const StreamystatsUrlField = (props: TextRowProps) => (
  <SearchEngineUrlField {...props} integration='streamystats' />
);
const MarlinUrlField = (props: TextRowProps) => (
  <SearchEngineUrlField {...props} integration='marlin' />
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
  const resetSeerr = useSeerrReset();
  // The form keeps the address typed in it: a reset draws it anew.
  const [seerrResets, setSeerrResets] = useState(0);
  // Addresses, a key and a password are typed here.
  useDismissKeyboardOnLeave(useIsOwnScreen());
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
      groupPieces={{ seerr: <SeerrSettings key={seerrResets} /> }}
      resetSeerr={(seerr) => {
        resetSeerr(seerr);
        setSeerrResets((count) => count + 1);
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
