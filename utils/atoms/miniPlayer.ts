import { atom } from "jotai";

/**
 * The bottom inset iOS last measured for a tab, by the size of the tab it was
 * measured with ("402x874"). iOS counts the floating tabs in it only once the
 * tab is on screen, so the others take the bar's place from here.
 * By size, because the inset of an upright phone is not the one of a phone on
 * its side.
 */
export const miniPlayerBottomInsetsAtom = atom<Record<string, number>>({});
