import { Redirect, useSegments } from "expo-router";
import type { ReactNode } from "react";

/**
 * Sends "/" to Home and renders `children` everywhere else.
 *
 * "/" lands on the tabs group's index route, and native tabs render only their
 * tabs: the app launched on a black screen. The tabs layout cannot read the
 * segments itself for this: they change on every navigation, so the layout
 * re-rendered and recreated every tab trigger on each tab switch. Here the
 * read is the whole component, and `children` is the same element on each
 * render, so React skips the tabs.
 */
export const TabsIndexGate = ({ children }: { children: ReactNode }) => {
  const segments = useSegments();
  if (segments.at(-1) === "(tabs)") {
    return <Redirect href='/(auth)/(tabs)/(home)' />;
  }
  return children;
};
