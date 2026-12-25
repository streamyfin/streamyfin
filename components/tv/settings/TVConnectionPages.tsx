/** The TV's pages of the "Connections" section. */
import { useAtomValue } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { serverUrlStatusMessage } from "@/components/common/ServerUrlStatusText";
import {
  type UrlIntegration,
  useAskIntegrationsAgain,
  useDisableStreamystats,
  useIntegrationAddress,
  useRefreshPluginSettings,
} from "@/hooks/useIntegrationSettings";
import { apiAtom } from "@/providers/JellyfinProvider";
import { storage } from "@/utils/mmkv";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVActionRow } from "./rows/TVActionRow";
import { TVInfoRow } from "./rows/TVInfoRow";
import { TVTextRow, type TVTextRowProps } from "./rows/TVTextRow";
import { IntegrationHeaders, JellyfinHeaders } from "./TVHeaderRows";
import { TVSettingsPage } from "./TVSettingsPage";

/** The address the server was added with, and the one the app reaches it at now. */
const CurrentServer = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const api = useAtomValue(apiAtom);
  return (
    <>
      <TVInfoRow
        id='remote-url'
        title={t("home.settings.network.remote_url")}
        value={
          storage.getString("serverUrl") ??
          t("home.settings.network.not_configured")
        }
        about={about}
        preferred={preferred}
      />
      <TVInfoRow
        id='active-url'
        title={t("home.settings.network.active_url")}
        value={api?.basePath ?? t("home.settings.network.not_connected")}
        about={about}
      />
    </>
  );
};

const NETWORK_PIECES = {
  "current-server": CurrentServer,
  "custom-headers": JellyfinHeaders,
};

export const NetworkTVPage = () => (
  <TVSettingsPage page='network' pieces={NETWORK_PIECES} />
);

/** An integration's address, with what its server answered on the left. */
const IntegrationUrlRow = ({
  integration,
  look,
  value,
  onChange,
  ...row
}: TVTextRowProps & { readonly integration: UrlIntegration }) => {
  const { t } = useTranslation();
  const address = useIntegrationAddress(integration, { value, onChange });
  const answer = address.answer && serverUrlStatusMessage(address.answer, t);
  return (
    <TVTextRow
      {...row}
      // A row that cannot change says why first.
      look={
        answer && !look.notice
          ? { ...look, notice: { text: answer, locked: false } }
          : look
      }
      value={address.value}
      keyboardType='url'
      onChange={address.write}
    />
  );
};
const StreamystatsUrlRow = (props: TVTextRowProps) => (
  <IntegrationUrlRow {...props} integration='streamystats' />
);
const MarlinUrlRow = (props: TVTextRowProps) => (
  <IntegrationUrlRow {...props} integration='marlin' />
);

const DisableStreamystats = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const { locked, off, disable } = useDisableStreamystats();
  const title = t("home.settings.plugins.streamystats.disable_streamystats");
  const reason = locked
    ? t("home.settings.disabled_by_admin")
    : off
      ? t("home.settings.disabled_reasons.no_streamystats_url")
      : undefined;
  return (
    <TVActionRow
      id='streamystats-disable'
      title={title}
      panel={{ title, about }}
      preferred={preferred}
      closed={reason === undefined ? undefined : { text: reason, locked }}
      onPress={disable}
    />
  );
};

const RefreshPluginSettings = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const refresh = useRefreshPluginSettings();
  const [busy, setBusy] = useState(false);
  const title = t("home.settings.plugins.streamystats.refresh_from_server");
  return (
    <TVActionRow
      id='refresh-plugin-settings'
      title={title}
      panel={{ title, about }}
      preferred={preferred}
      busy={busy}
      onPress={async () => {
        setBusy(true);
        await refresh();
        setBusy(false);
      }}
    />
  );
};

const INTEGRATION_PIECES = {
  "seerr-headers": (row: TVRowPlacement) => (
    <IntegrationHeaders {...row} integration='seerr' />
  ),
  "streamystats-disable": DisableStreamystats,
  "streamystats-headers": (row: TVRowPlacement) => (
    <IntegrationHeaders {...row} integration='streamystats' />
  ),
  "marlin-headers": (row: TVRowPlacement) => (
    <IntegrationHeaders {...row} integration='marlin' />
  ),
  "refresh-plugin-settings": RefreshPluginSettings,
};
const INTEGRATION_TEXT_ROWS = {
  streamyStatsServerUrl: StreamystatsUrlRow,
  marlinServerUrl: MarlinUrlRow,
};

export const IntegrationsTVPage = () => {
  useAskIntegrationsAgain();
  return (
    <TVSettingsPage
      page='integrations'
      pieces={INTEGRATION_PIECES}
      textRows={INTEGRATION_TEXT_ROWS}
    />
  );
};
