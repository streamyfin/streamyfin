import { useLocalSearchParams, useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { TVLibrarySheet } from "@/components/library/TVLibrarySheet";
import useRouter from "@/hooks/useAppRouter";
import { userAtom } from "@/providers/JellyfinProvider";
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
  const navigation = useNavigation();
  const { list } = useLocalSearchParams<{ list: string }>();
  const sheet = useAtomValue(tvLibrarySheetAtom);
  const user = useAtomValue(userAtom);
  const submission = useRef(createSubmission()).current;

  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
    };
  }, [submission]);

  // The redirect to the sign-in page replaces the top route only, this one.
  // The sheet under it has to go in the same update, or it would stay in the
  // stack below the sign-in page.
  useEffect(() => {
    if (user) return;
    const state = navigation.getState();
    const under = state?.routes.find(({ name }) => name === SHEET_ROUTE);
    if (!state || !under) return;
    navigation.dispatch({
      ...StackActions.pop(),
      source: under.key,
      target: state.key,
    });
  }, [navigation, user]);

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
