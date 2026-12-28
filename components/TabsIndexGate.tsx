import { Redirect, useSegments } from "expo-router";
import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { userAtom } from "@/utils/atoms/api";

/**
 * Sends "/" to Home and renders `children` everywhere else, for a signed in
 * user only. A signed out launch opens here before the redirect to sign in:
 * native tabs that mounted queued a preload of each tab, which the redirect left
 * with no navigator to handle it, a red box for each in development.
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
  const user = useAtomValue(userAtom);
  // Signed out as redirectForAuth reads it, or a user with no Id gets past here.
  if (!user?.Id) return null;
  if (segments.at(-1) === "(tabs)") {
    return <Redirect href='/(auth)/(tabs)/(home)' />;
  }
  return children;
};
