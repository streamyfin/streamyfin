import { atom } from "jotai";

/** The audio screen is wanted. Only `AudioPlayerController` presents and dismisses it. */
export const audioPlayerOpenAtom = atom(false);
