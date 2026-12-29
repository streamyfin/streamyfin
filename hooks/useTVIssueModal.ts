import { useCallback } from "react";
import useRouter from "@/hooks/useAppRouter";
import { useSeerr } from "@/hooks/useSeerr";
import {
  type TVIssueModalState,
  tvIssueModalAtom,
} from "@/utils/atoms/tvIssueModal";
import { store } from "@/utils/store";
import { armPressedOpener } from "@/utils/tvModalOpener";

/** Opens the TV's report issue sheet for a title. */
export const useTVIssueModal = () => {
  const router = useRouter();
  const { seerrApi } = useSeerr();

  const showIssueModal = useCallback(
    (params: NonNullable<TVIssueModalState>) => {
      // Bind the draft to the server that resolved the title's media id: a
      // plugin refresh can swap the client while the sheet is open, and the
      // id would mean another title or nothing on the replacement server.
      store.set(tvIssueModalAtom, {
        ...params,
        seerrServerUrl: seerrApi?.axios?.defaults?.baseURL,
      });
      armPressedOpener();
      router.push("/(auth)/tv-issue-modal");
    },
    [router, seerrApi],
  );

  return { showIssueModal };
};
