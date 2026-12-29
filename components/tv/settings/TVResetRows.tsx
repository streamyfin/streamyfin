/** The TV's resets: of a page, on its last row, and of everything, on the root. */
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { toast } from "sonner-native";
import {
  eraseSentences,
  leftSentences,
} from "@/components/settings/resetQuestion";
import { useResetAll } from "@/components/settings/useResetAll";
import {
  type ResetWriters,
  useErasedByReset,
  useResetSettings,
} from "@/hooks/useResetSettings";
import { scaleSize } from "@/utils/scaleSize";
import type { PageId } from "@/utils/settings/types";
import { TVActionRow } from "./rows/TVActionRow";
import { useTVConfirm } from "./useTVConfirm";

/**
 * The last row of a page, dimmed while nothing on it was changed. It asks first
 * when an address or a key the user typed would go.
 */
export const TVResetPageRow = ({
  page,
  place,
  changed,
  writers,
}: {
  readonly page: PageId;
  readonly place: string;
  readonly changed: boolean;
  readonly writers: ResetWriters;
}) => {
  const { t } = useTranslation();
  const confirm = useTVConfirm();
  const erasedBy = useErasedByReset();
  const reset = useResetSettings();
  // The profile can answer while the question is open.
  const latest = useRef(writers);
  useEffect(() => {
    latest.current = writers;
  });

  const sentences = () =>
    eraseSentences(erasedBy(page, latest.current)).map((key) => t(key));
  const resetPage = async () => {
    for (const sentence of leftSentences(await reset(page, latest.current))) {
      toast.error(t(sentence));
    }
  };
  const title = t("home.settings.reset.page");
  return (
    // Apart from the page's last group, which it is not of.
    <View style={{ marginTop: scaleSize(16) }}>
      <TVActionRow
        id='reset-page'
        title={title}
        panel={{ title, description: t("home.settings.reset.all_description") }}
        closed={
          changed
            ? undefined
            : { text: t("home.settings.reset.nothing_changed"), locked: false }
        }
        onPress={() => {
          if (sentences().length === 0) {
            resetPage();
            return;
          }
          confirm({
            title: t("home.settings.reset.page_confirm_title"),
            sentences,
            confirmLabel: t("library.filters.reset"),
            place,
            onConfirm: resetPage,
          });
        }}
      />
    </View>
  );
};

/** "Reset all settings", under the Advanced section of the root. */
export const TVResetAllRow = () => {
  const { t } = useTranslation();
  const confirm = useTVConfirm();
  const { prepare, resetAll, pending, writers } = useResetAll();
  const title = t("home.settings.reset.all");
  return (
    <>
      <TVActionRow
        id='reset-all'
        busy={pending}
        title={title}
        panel={{ title, description: t("home.settings.reset.all_description") }}
        onPress={() => {
          prepare();
          confirm({
            title: t("home.settings.reset.all_confirm_title"),
            sentences: () => [
              t("home.settings.reset.all_confirm_changes"),
              t("home.settings.reset.all_confirm_integrations_tv"),
              t("home.settings.reset.all_confirm_kept"),
            ],
            confirmLabel: t("library.filters.reset"),
            place: t("home.settings.settings_title"),
            onConfirm: resetAll,
          });
        }}
      />
      {writers}
    </>
  );
};
