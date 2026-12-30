import { useAtomValue } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { toast } from "sonner-native";
import { useDownloadedBooksRevision } from "@/hooks/useDownloadedBooksRevision";
import { useHaptic } from "@/hooks/useHaptic";
import { userAtom } from "@/utils/atoms/api";
import { deleteBookDownload } from "@/utils/audiobooks/downloads";
import { getDownloadedBooks } from "@/utils/audiobooks/storage";
import { logAndCaptureError } from "@/utils/log";
import { ActionRow } from "./rows/ActionRow";
import { SettingsPage } from "./SettingsPage";

/** Deletes the audiobooks downloaded from this server, once confirmed, with how many there are. */
const AudiobookDownloadsRow = () => {
  const { t } = useTranslation();
  const user = useAtomValue(userAtom);
  const successHaptic = useHaptic("success");
  // Without a server id every server's books would be this one's.
  const serverId = user?.ServerId;
  // Read again each time a book comes or goes, deleted here or not.
  const downloadsRevision = useDownloadedBooksRevision();
  // biome-ignore lint/correctness/useExhaustiveDependencies(downloadsRevision): a new downloadsRevision reads the device's downloads again
  const downloadedCount = useMemo(
    () => (serverId ? getDownloadedBooks(serverId).length : 0),
    [serverId, downloadsRevision],
  );

  const onDelete = useCallback(() => {
    Alert.alert(
      t("audiobooks.settings.delete_downloads"),
      t("audiobooks.settings.delete_downloads_confirm"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.delete"),
          style: "destructive",
          onPress: async () => {
            if (!serverId) return;
            let failed = false;
            for (const entry of getDownloadedBooks(serverId)) {
              try {
                await deleteBookDownload(entry.book);
              } catch (error) {
                failed = true;
                logAndCaptureError(
                  "Deleting an audiobook download failed",
                  error,
                );
              }
            }
            // What is left, failed or downloaded meanwhile, stays counted:
            // the count follows the list.
            if (failed) {
              toast.error(t("audiobooks.settings.delete_downloads_failed"));
              return;
            }
            successHaptic();
            toast.success(t("audiobooks.settings.downloads_deleted"));
          },
        },
      ],
    );
  }, [t, serverId, successHaptic]);

  return (
    <ActionRow
      id='audiobook-downloads'
      title={t("audiobooks.settings.delete_downloads")}
      description={t("audiobooks.book_count", { count: downloadedCount })}
      destructive
      disabled={downloadedCount === 0}
      onPress={onDelete}
    />
  );
};

/**
 * The audiobooks page, after Music as on develop and in the plugin's form
 * (S47), drawn from the settings layout. Not on TV, which has no audiobook
 * player. Covered by components/settings/AudiobookSettingsPage.test.tsx.
 */
export const AudiobooksSettingsPage = () => (
  <SettingsPage
    page='audiobooks'
    pieces={{ "audiobook-downloads": <AudiobookDownloadsRow /> }}
  />
);
