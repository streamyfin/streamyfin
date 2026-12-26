import { useCallback, useEffect } from "react";
import { TVUserSwitchEntry } from "@/components/login/TVUserSwitchEntry";
import useRouter from "@/hooks/useAppRouter";
import { useTVSheetEndsWithSession } from "@/hooks/useTVSheetEndsWithSession";
import {
  leaveTVUserSwitchEntry,
  tvUserSwitchEntryAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import { store } from "@/utils/store";

const SHEET_ROUTE = "(auth)/tv-user-switch-modal";

/**
 * The PIN or password step of the user switch sheet, over it. tvOS closes the
 * top route on Menu without asking JavaScript, so a step back there takes a
 * route of its own.
 */
// Covered by hooks/useTVUserSwitchEntry.test.tsx.
export default function TVUserSwitchEntryModal() {
  const router = useRouter();
  useTVSheetEndsWithSession(SHEET_ROUTE);

  // Menu reaches this route only by unmounting it.
  useEffect(() => leaveTVUserSwitchEntry, []);

  const back = useCallback(() => {
    if (store.get(tvUserSwitchEntryAtom)?.submission.dismiss()) router.back();
  }, [router]);

  return <TVUserSwitchEntry over onBack={back} />;
}
