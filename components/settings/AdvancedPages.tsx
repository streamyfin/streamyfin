/**
 * The pages of the "Advanced" section besides the video player's, drawn from
 * the settings layout.
 */
import { useTranslation } from "react-i18next";
import { useIntroSheet } from "@/providers/IntroSheetProvider";
import { storage } from "@/utils/mmkv";
import { getVersionInfo } from "@/utils/version";
import { MusicCacheSettings } from "./MusicCacheSettings";
import { ActionRow } from "./rows/ActionRow";
import { InfoRow } from "./rows/InfoRow";
import { LinkRow } from "./rows/LinkRow";
import { SettingsPage } from "./SettingsPage";
import {
  ClearImageCache,
  DeleteDownloadedFiles,
  StorageUsage,
} from "./StorageSettings";

export const StorageSettingsPage = () => (
  <SettingsPage
    page='storage'
    pieces={{
      "storage-usage": <StorageUsage />,
      "downloaded-files": <DeleteDownloadedFiles />,
      "music-cache": <MusicCacheSettings />,
      "image-cache": <ClearImageCache />,
    }}
  />
);

export const LogsSettingsPage = () => {
  const { t } = useTranslation();
  return (
    <SettingsPage
      page='logs'
      pieces={{
        logs: (
          <LinkRow
            id='logs'
            title={t("home.settings.logs.logs_title")}
            href='/settings/logs/viewer/page'
          />
        ),
      }}
    />
  );
};

export const AboutSettingsPage = () => {
  const { t } = useTranslation();
  const { showIntro } = useIntroSheet();
  // dev → "0.54.1 · branch · commit", develop/CI → "0.54.1 · commit · #run", production → "0.54.1".
  const { display: version } = getVersionInfo();
  return (
    <SettingsPage
      page='about'
      pieces={{
        "app-version": (
          <InfoRow
            id='app-version'
            title={t("home.settings.user_info.app_version")}
            value={version}
          />
        ),
        intro: (
          <ActionRow
            id='intro'
            title={t("home.settings.intro.show_intro")}
            onPress={showIntro}
          />
        ),
        // The intro shows again at the next start.
        "reset-intro": (
          <ActionRow
            id='reset-intro'
            title={t("home.settings.intro.reset_intro")}
            destructive
            onPress={() => storage.set("hasShownIntro", false)}
          />
        ),
      }}
    />
  );
};
