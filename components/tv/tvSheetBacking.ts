import { Platform } from "react-native";
import { TV_PANEL_BACKING } from "@/constants/Colors";

/**
 * The backing a TV sheet draws behind its content. Android TV does not blur
 * what is behind a BlurView, it only tints it, so without one the page shows
 * through the sheet. Apple TV really blurs: no backing, the sheet stays frosted
 * glass, unless it lies over another sheet, whose cards it has to hide.
 */
export const tvSheetBacking = (over = false) =>
  over || Platform.OS === "android"
    ? { backgroundColor: TV_PANEL_BACKING }
    : undefined;
