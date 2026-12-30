import { useLocalSearchParams } from "expo-router";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { TVLibrarySheet } from "@/components/library/TVLibrarySheet";
import useRouter from "@/hooks/useAppRouter";
import { useTVSheetEndsWithSession } from "@/hooks/useTVSheetEndsWithSession";
import { tvLibrarySheetAtom } from "@/utils/atoms/tvLibrarySheet";
import { createSubmission } from "@/utils/submission";

const SHEET_ROUTE = "(auth)/tv-library-sheet-modal";

/**
 * One list of the library sheet, over it. tvOS closes the top route on Menu
 * without asking JavaScript, so a step back there takes a route of its own.
 */
// Covered by hooks/useTVLibrarySheet.test.tsx.
export default function TVLibraryListModal() {
  const router = useRouter();
  const { list } = useLocalSearchParams<{ list: string }>();
  const sheet = useAtomValue(tvLibrarySheetAtom);
  const submission = useRef(createSubmission()).current;

  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
    };
  }, [submission]);

  useTVSheetEndsWithSession(SHEET_ROUTE);

  const close = useCallback(() => {
    if (submission.dismiss()) router.back();
  }, [router, submission]);

  if (!sheet?.groups.some((group) => group.key === list)) return null;

  return (
    <TVLibrarySheet
      sheet={sheet}
      placement='bottom'
      list={list}
      onClose={close}
    />
  );
}
