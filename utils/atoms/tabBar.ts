import { atom } from "jotai";

/**
 * The window widths at which a label of the tab capsule was cut: the capsule
 * stays short at those until the app restarts. None ever leaves the list: the
 * spaces would return, then the cut.
 */
export const tabLabelsCutWidthsAtom = atom<readonly number[]>([]);
