import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet } from "react-native";
import { toast } from "sonner-native";
import { Colors } from "@/constants/Colors";
import { useConfirmDelete } from "@/hooks/useConfirmDelete";
import {
  type ResetWriters,
  useErasedByReset,
  useResetSettings,
} from "@/hooks/useResetSettings";
import type { PageId } from "@/utils/settings/types";
import { eraseSentences, leftSentences } from "./resetQuestion";
import { ActionRow } from "./rows/ActionRow";
import { RowText } from "./rows/RowFrame";
import { useResetAll } from "./useResetAll";

/**
 * The link at the bottom of a page, greyed while nothing on it was changed. It
 * asks first when an address or a key the user typed would go.
 */
export const ResetPageLink = ({
  page,
  changed,
  writers,
}: {
  readonly page: PageId;
  readonly changed: boolean;
  readonly writers: ResetWriters;
}) => {
  const { t } = useTranslation();
  const confirm = useConfirmDelete();
  const erasedBy = useErasedByReset();
  const reset = useResetSettings();
  // The profile can answer while the question is open.
  const latest = useRef(writers);
  useEffect(() => {
    latest.current = writers;
  });

  const resetPage = async () => {
    for (const sentence of leftSentences(await reset(page, latest.current))) {
      toast.error(t(sentence));
    }
  };
  const ask = (erased: ReturnType<typeof erasedBy>) => {
    if (erased.length === 0) return resetPage();
    confirm({
      title: t("home.settings.reset.page_confirm_title"),
      message: eraseSentences(erased)
        .map((sentence) => t(sentence))
        .join("\n\n"),
      confirmLabel: t("library.filters.reset"),
      longMessage: true,
      onConfirm: () => {
        // An address saved while the question was open is not in it.
        const now = erasedBy(page, latest.current);
        return now.join() === erased.join() ? resetPage() : ask(now);
      },
    });
  };

  return (
    <Pressable
      testID='settings-reset-page'
      onPress={() => ask(erasedBy(page, writers))}
      disabled={!changed}
      accessibilityRole='button'
      accessibilityState={{ disabled: !changed }}
      style={({ pressed }) => [
        styles.link,
        (pressed || !changed) && styles.faded,
      ]}
    >
      <RowText style={styles.linkText}>{t("home.settings.reset.page")}</RowText>
    </Pressable>
  );
};

/** "Reset all settings", under the Advanced section, behind a question. */
export const ResetAllRow = () => {
  const { t } = useTranslation();
  const confirm = useConfirmDelete();
  const { prepare, resetAll, pending, writers } = useResetAll();

  const ask = () => {
    prepare();
    confirm({
      title: t("home.settings.reset.all_confirm_title"),
      message: [
        t("home.settings.reset.all_confirm_changes"),
        t("home.settings.reset.all_confirm_integrations"),
        t("home.settings.reset.all_confirm_kept"),
      ].join("\n\n"),
      confirmLabel: t("library.filters.reset"),
      longMessage: true,
      onConfirm: resetAll,
    });
  };

  return (
    <>
      <ActionRow
        id='reset-all'
        title={t("home.settings.reset.all")}
        description={t("home.settings.reset.all_description")}
        destructive
        disabled={pending}
        onPress={ask}
      />
      {writers}
    </>
  );
};

const styles = StyleSheet.create({
  link: {
    alignSelf: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 16,
  },
  linkText: {
    fontSize: 15,
    color: Colors.primaryLightRGB,
    textAlign: "center",
  },
  faded: { opacity: 0.5 },
});
