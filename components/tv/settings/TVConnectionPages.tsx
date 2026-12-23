/** The TV's pages of the "Connections" section. */
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { apiAtom } from "@/providers/JellyfinProvider";
import { storage } from "@/utils/mmkv";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVInfoRow } from "./rows/TVInfoRow";
import { JellyfinHeaders } from "./TVHeaderRows";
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
