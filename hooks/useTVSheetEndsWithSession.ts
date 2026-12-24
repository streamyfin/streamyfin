import { useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { userAtom } from "@/providers/JellyfinProvider";

/**
 * For a list in a route of its own over a sheet's. The redirect to the sign-in
 * page replaces the top route only, the list. The sheet under it has to go in
 * the same update, or it would stay in the stack below the sign-in page.
 */
export const useTVSheetEndsWithSession = (sheetRoute: string | undefined) => {
  const navigation = useNavigation();
  const user = useAtomValue(userAtom);

  useEffect(() => {
    if (user || !sheetRoute) return;
    const state = navigation.getState();
    const under = state?.routes.find(({ name }) => name === sheetRoute);
    if (!state || !under) return;
    navigation.dispatch({
      ...StackActions.pop(),
      source: under.key,
      target: state.key,
    });
  }, [navigation, sheetRoute, user]);
};
