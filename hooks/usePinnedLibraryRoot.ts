import { useNavigation } from "expo-router";
import {
  CommonActions,
  type NavigationState,
  useNavigationState,
} from "expo-router/react-navigation";
import { useEffect, useMemo } from "react";
import { useTabBarLibrary } from "@/hooks/useTabBarLibrary";
import {
  startsOnRoot,
  tabBarLibraryRoot,
} from "@/utils/library/pinnedLibraryRoot";

/** The stack of the pinned tab, read from the navigator the tabs are in. */
const pinnedStack = (state: NavigationState) => {
  for (const { state: tabs } of state.routes) {
    for (const tab of tabs?.routes ?? []) {
      if (tab.name === "(pinned)") return tab.state;
    }
  }
  return undefined;
};

/**
 * Starts the pinned tab's stack on the library the user chose, and again when
 * they choose another. A layout cannot say so itself: Expo Router reads the
 * first screen of a stack from a constant, and this one depends on a setting.
 *
 * Called above the tabs, not in the pinned tab: a tab is mounted before it is
 * first opened, and the router ignores what such a tab dispatches. From here
 * the library is in place by the time the user gets to it.
 */
export const usePinnedLibraryRoot = () => {
  const navigation = useNavigation();
  const library = useTabBarLibrary();
  const root = useMemo(() => library && tabBarLibraryRoot(library), [library]);
  const stack = useNavigationState(pinnedStack);

  useEffect(() => {
    // No complete state yet: the stack has not mounted, and this runs again
    // once it has. The router takes a reset with a complete state only.
    if (!root || stack?.stale !== false) return;
    if (startsOnRoot(stack.routes[0], root)) return;
    navigation.dispatch({
      ...CommonActions.reset({ ...stack, index: 0, routes: [root] }),
      target: stack.key,
    });
  }, [navigation, root, stack]);
};
