import { useIsFocused } from "expo-router";
import type { MaterialTopTabNavigationProp } from "expo-router/js-top-tabs";
import type { ParamListBase } from "expo-router/react-navigation";
import { type ReactElement, useEffect, useState } from "react";

interface Props {
  children: ReactElement;
  route: { name: string };
  navigation: MaterialTopTabNavigationProp<ParamListBase>;
}

/**
 * One page of a top tabs layout, given as its `screenLayout`: it draws nothing
 * until its first visit, then keeps its content.
 *
 * Those layouts set `lazy: false`. With `lazy: true` Expo Router gives a tab
 * its real key on the first tap, so React replaces the page during the slide,
 * and the iOS pager then stops one page too far
 * (https://github.com/callstack/react-native-pager-view/pull/1224). Waiting
 * here instead keeps the tabs nobody opens from sending their requests.
 */
export const TopTabPage = ({ children, route, navigation }: Props) => {
  const isFocused = useIsFocused();
  const [visited, setVisited] = useState(isFocused);
  if (isFocused && !visited) setVisited(true);

  // The finger already shows the page beside the open one, before it is focused.
  useEffect(() => {
    if (visited) return;
    return navigation.addListener("swipeStart", () => {
      const { index, routeNames, routes } = navigation.getState();
      const distance =
        routeNames.indexOf(route.name) - routeNames.indexOf(routes[index].name);
      if (Math.abs(distance) === 1) setVisited(true);
    });
  }, [visited, navigation, route.name]);

  return visited ? children : null;
};
