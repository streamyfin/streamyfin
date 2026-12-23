import { atom } from "jotai";

/**
 * A label of the tab capsule was cut once: the capsule stays short until the
 * app restarts. Never back to false: the spaces would return, then the cut.
 */
export const tabLabelsCutAtom = atom(false);
