import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, type ViewInstance } from "react-native";
import { TVSheetTiming } from "@/constants/TVSheet";
import useRouter from "@/hooks/useAppRouter";
import { type TVConfirm, tvConfirmAtom } from "@/utils/atoms/tvConfirm";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { store } from "@/utils/store";
import { createSubmission } from "@/utils/submission";
import { TVActionRow } from "./rows/TVActionRow";
import { TVPageTitle } from "./rows/TVGroupHeader";
import { type TVPanelContent, TVSettingsSplit } from "./TVSettingsPanel";
import { useTVRowsList } from "./useTVRowsList";

/**
 * A question on a page of its own, what the yes does on the left. "Cancel" has
 * the focus: a press too many changes nothing.
 */
export const TVConfirmPage = () => {
  const confirm = useAtomValue(tvConfirmAtom);
  useEffect(
    () => () => {
      // Lets go of the page that asked.
      store.set(tvConfirmAtom, null);
    },
    [],
  );
  return confirm ? <Question confirm={confirm} /> : null;
};

const Question = ({ confirm }: { readonly confirm: TVConfirm }) => {
  const { t } = useTranslation();
  const router = useRouter();
  const rowsList = useTVRowsList();
  const cancelRef = useRef<ViewInstance>(null);
  const [sentences, setSentences] = useState(confirm.sentences);
  // After a text typed, tvOS closes its keyboard once this page is up: it drops
  // the focus "Cancel" asks for, and leaves it in the tab bar.
  const [reached, setReached] = useState(false);
  useEffect(() => {
    if (reached) return;
    const timer = setInterval(
      () => requestTVFocus(cancelRef.current),
      TVSheetTiming.focusRetryMs,
    );
    return () => clearInterval(timer);
  }, [reached]);
  const onFocusChange = (focused: boolean) => {
    if (focused) setReached(true);
  };
  // Android TV can deliver one press twice, and a second back would close the
  // page under this one (utils/submission.ts).
  const submission = useRef(createSubmission()).current;
  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
    };
  }, [submission]);

  const panel: TVPanelContent = {
    title: confirm.title,
    description: sentences.join("\n\n"),
  };
  const cancel = () => {
    if (submission.dismiss()) router.back();
  };
  const accept = () => {
    const now = confirm.sentences();
    // Against what this render shows: the same press sent twice asks twice.
    if (now.length > 0 && now.join("\n") !== sentences.join("\n")) {
      setSentences(now);
      requestTVFocus(cancelRef.current);
      return;
    }
    if (!submission.dismiss()) return;
    // Before going back: the row that asked renders while this page covers it.
    confirm.onConfirm();
    router.back();
  };

  return (
    <TVSettingsSplit place={confirm.place} initial={panel}>
      <ScrollView {...rowsList}>
        <TVPageTitle text={confirm.title} />
        <TVActionRow
          id='confirm-cancel'
          title={t("common.cancel")}
          panel={panel}
          onFocusChange={onFocusChange}
          preferred
          focusRef={cancelRef}
          onPress={cancel}
        />
        <TVActionRow
          id='confirm-accept'
          title={confirm.confirmLabel}
          panel={panel}
          onFocusChange={onFocusChange}
          onPress={accept}
        />
      </ScrollView>
    </TVSettingsSplit>
  );
};
