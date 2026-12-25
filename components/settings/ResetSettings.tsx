import { atom, useAtomValue, useStore } from "jotai";
import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet } from "react-native";
import { toast } from "sonner-native";
import { useConfirmDelete } from "@/hooks/useConfirmDelete";
import { useMediaPreferences } from "@/hooks/useMediaPreferences";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import {
  type ResetWriters,
  useErasedByReset,
  useResetSettings,
  useSeerrReset,
} from "@/hooks/useResetSettings";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import type { PageId, SettingKey } from "@/utils/settings/types";
import { ActionRow } from "./rows/ActionRow";
import { RowText } from "./rows/RowFrame";

/** What the question of a page says of each address and key it takes away. */
const ERASES: Partial<Record<SettingKey, string>> = {
  seerrServerUrl: "home.settings.reset.erases_seerr_address",
  seerrApiKey: "home.settings.reset.erases_seerr_key",
  streamyStatsServerUrl: "home.settings.reset.erases_streamystats_address",
  marlinServerUrl: "home.settings.reset.erases_marlin_address",
  openSubtitlesApiKey: "home.settings.reset.erases_opensubtitles_key",
};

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
    if (await reset(page, latest.current)) {
      toast.error(t("home.settings.reset.profile_left"));
    }
  };
  const ask = (erased: ReturnType<typeof erasedBy>) => {
    if (erased.length === 0) return resetPage();
    const sentences = erased.flatMap((key) => ERASES[key] ?? []);
    if (erased.includes("seerrServerUrl") || erased.includes("seerrApiKey")) {
      sentences.push("home.settings.reset.seerr_sign_in_again");
    }
    confirm({
      title: t("home.settings.reset.page_confirm_title"),
      message: sentences.map((sentence) => t(sentence)).join("\n\n"),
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

interface AllResetWriters extends ResetWriters {
  readonly askAgain: () => void;
}

/**
 * The writers of the settings home, which has none of its own: the Jellyfin
 * profile's asks the server, so it is mounted with the question and has its
 * answer by the time the user gives theirs.
 */
const AllWriters = ({ ref }: { readonly ref: Ref<AllResetWriters> }) => {
  const queryClient = useNetworkAwareQueryClient();
  const { updateMediaSettings, serverVersion, isReady } = useMediaPreferences();
  const { available: syncPlay } = useSyncPlay();
  const resetSeerr = useSeerrReset();
  useImperativeHandle(ref, () => ({
    syncPlay,
    serverVersion,
    updateMediaSettings,
    profileReady: isReady,
    resetSeerr,
    // The integrations' page does it for its readers, and is not there. After
    // the screens still mounted have rendered with the new settings.
    askAgain: () =>
      setTimeout(() => {
        for (const family of ["search", "streamystats"]) {
          queryClient.invalidateQueries({ queryKey: [family] });
        }
      }, 0),
  }));
  return null;
};

/**
 * True until the server has answered for the profile. Outside the row, which
 * the user can leave and find again meanwhile.
 */
const resetAllPendingAtom = atom(false);

/** "Reset all settings", under the Advanced section, behind a question. */
export const ResetAllRow = () => {
  const { t } = useTranslation();
  const confirm = useConfirmDelete();
  const reset = useResetSettings();
  const store = useStore();
  const pending = useAtomValue(resetAllPendingAtom);
  const [asked, setAsked] = useState(false);
  const writers = useRef<AllResetWriters>(null);

  const ask = () => {
    setAsked(true);
    confirm({
      title: t("home.settings.reset.all_confirm_title"),
      message: [
        t("home.settings.reset.all_confirm_changes"),
        t("home.settings.reset.all_confirm_integrations"),
        t("home.settings.reset.all_confirm_kept"),
      ].join("\n\n"),
      confirmLabel: t("library.filters.reset"),
      longMessage: true,
      onConfirm: async () => {
        // Read at the press: two questions can be open. A second reset would
        // find nothing left to send, and call done a write still refused.
        if (!writers.current || store.get(resetAllPendingAtom)) return;
        store.set(resetAllPendingAtom, true);
        try {
          const left = reset("all", writers.current);
          writers.current.askAgain();
          if (await left) {
            toast.error(t("home.settings.reset.profile_left"));
          } else {
            toast.success(t("home.settings.reset.all_done"));
          }
        } finally {
          store.set(resetAllPendingAtom, false);
        }
      },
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
      {asked ? <AllWriters ref={writers} /> : null}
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
  linkText: { fontSize: 15, color: "#C9A3FF", textAlign: "center" },
  faded: { opacity: 0.5 },
});
