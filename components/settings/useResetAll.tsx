/** "Reset all settings", for the phone's row and the TV's. */
import { useAtomValue, useStore } from "jotai";
import {
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useMediaPreferences } from "@/hooks/useMediaPreferences";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import {
  type ResetWriters,
  resetPendingAtom,
  useResetSettings,
  useSeerrReset,
} from "@/hooks/useResetSettings";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { leftSentences } from "./resetQuestion";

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

export const useResetAll = (): {
  /** Called with the question. */
  readonly prepare: () => void;
  /** Called with its yes; says how it went. */
  readonly resetAll: () => Promise<void>;
  /** A reset is waiting for the server: no other starts. */
  readonly pending: boolean;
  /** Drawn by the row, nothing on screen. */
  readonly writers: ReactNode;
} => {
  const { t } = useTranslation();
  const reset = useResetSettings();
  const store = useStore();
  const pending = useAtomValue(resetPendingAtom);
  const [asked, setAsked] = useState(false);
  const writers = useRef<AllResetWriters>(null);
  return {
    prepare: () => setAsked(true),
    resetAll: async () => {
      // Read at the press: two questions can be open.
      if (!writers.current || store.get(resetPendingAtom)) return;
      const resetting = reset("all", writers.current);
      writers.current.askAgain();
      const left = leftSentences(await resetting);
      for (const sentence of left) toast.error(t(sentence));
      if (left.length === 0) {
        toast.success(t("home.settings.reset.all_done"));
      }
    },
    pending,
    writers: asked ? <AllWriters ref={writers} /> : null,
  };
};
