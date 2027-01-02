import { useNavigation } from "expo-router";
import { StackActions, useNavigationState } from "expo-router/react-navigation";
import { useEffect, useState } from "react";

/**
 * For a sheet over a page that Menu can close. On Apple TV, UIKit answers Menu:
 * pressed while the sheet is coming up, it takes the page from under it. The
 * sheet goes too, or it would stay over a screen it has nothing to do with.
 */
export const useTVSheetEndsWithOpener = () => {
  const navigation = useNavigation();
  const routes = useNavigationState((state) => state.routes);
  // As the sheet mounts it is the top route, right over its opener.
  const [[openerKey, sheetKey]] = useState(() =>
    routes.slice(-2).map(({ key }) => key),
  );
  const isUp = (key: string) => routes.some((route) => route.key === key);
  const isOrphan = !!sheetKey && !isUp(openerKey) && isUp(sheetKey);

  useEffect(() => {
    const state = navigation.getState();
    if (!isOrphan || !state) return;
    navigation.dispatch({
      ...StackActions.pop(),
      source: sheetKey,
      target: state.key,
    });
  }, [isOrphan, navigation, sheetKey]);
};
