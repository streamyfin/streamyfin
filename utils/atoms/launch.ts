import * as SplashScreen from "expo-splash-screen";
import { atom } from "jotai";
import { store } from "@/utils/store";

/**
 * Flips to `true` once startup auth routing settles (or an error boundary
 * catches a startup crash), dismissing `TVLaunchCover` on Android TV.
 */
export const tvLaunchReadyAtom = atom(false);

export function releaseLaunchScreen(): void {
  store.set(tvLaunchReadyAtom, true);
  SplashScreen.hideAsync().catch(() => {});
}
