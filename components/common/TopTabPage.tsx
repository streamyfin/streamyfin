import { useIsFocused } from "expo-router";
import { type PropsWithChildren, useState } from "react";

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
export const TopTabPage = ({ children }: PropsWithChildren) => {
  const isFocused = useIsFocused();
  const [visited, setVisited] = useState(isFocused);
  if (isFocused && !visited) setVisited(true);

  return visited ? children : null;
};
