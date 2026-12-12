import { atom } from "jotai";

/**
 * Flips to `true` once startup auth routing settles (or an error boundary
 * catches a startup crash), dismissing `TVLaunchCover` on Android TV.
 */
export const tvLaunchReadyAtom = atom(false);
