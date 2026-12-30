import { useStateForPath } from "expo-router/react-navigation";

/**
 * What a library page saves its sort and filters under. A library can be open
 * in two tabs, and each has its own: the name of the tab's route group, which
 * is the same at every launch, then the library. A playlist's page opens from
 * any tab, and has one choice for all of them.
 *
 * The tab is read from the screens around the page and not from the one in
 * front: a page stays mounted behind the other tabs, and on the way back to it
 * the router still names the tab that is being left.
 */
export const useSavedFiltersId = (libraryId: string): string => {
  let route = useStateForPath()?.routes[0];
  let tab: string | undefined;
  // Down to the page itself, which is a screen of its tab's stack.
  while (route?.state) {
    tab = route.name;
    route = route.state.routes[0];
  }
  return tab && route?.name === "[libraryId]"
    ? `${tab}/${libraryId}`
    : libraryId;
};
