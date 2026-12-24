/** The TV's resets: of a page, on its last row, and of everything, on the root. */
import { useSetAtom } from "jotai";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { toast } from "sonner-native";
import { eraseSentences } from "@/components/settings/resetQuestion";
import { useResetAll } from "@/components/settings/useResetAll";
import useRouter from "@/hooks/useAppRouter";
import {
  type ResetWriters,
  useErasedByReset,
  useResetSettings,
} from "@/hooks/useResetSettings";
import { type TVConfirm, tvConfirmAtom } from "@/utils/atoms/tvConfirm";
import { scaleSize } from "@/utils/scaleSize";
import { TV_CONFIRM_ROUTE } from "@/utils/settings/routes";
import type { PageId } from "@/utils/settings/types";
import { armPressedOpener } from "@/utils/tvModalOpener";
import { TVActionRow } from "./rows/TVActionRow";

/** Opens the question from a row's press, which takes the focus back after it. */
const useTVConfirm = () => {
  const router = useRouter();
  const setConfirm = useSetAtom(tvConfirmAtom);
  return (confirm: TVConfirm) => {
    setConfirm(confirm);
    armPressedOpener();
    router.push(TV_CONFIRM_ROUTE);
  };
};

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
    if (await reset(page, latest.current)) {
      toast.error(t("home.settings.reset.profile_left"));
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
  const { prepare, resetAll, writers } = useResetAll();
  const title = t("home.settings.reset.all");
  return (
    <>
      <TVActionRow
        id='reset-all'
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
