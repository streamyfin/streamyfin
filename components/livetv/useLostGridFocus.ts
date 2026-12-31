import { useCallback, useState } from "react";
import { Platform } from "react-native";

/**
 * Says when the grid that holds the focus goes. Android TV then looks for a new
 * focus in the cards' own container, gone as well, and falls back to the first
 * tab, which opens. `focusLost` turns true in the render that drops the grid:
 * given as hasTVPreferredFocus to a control that stays, it lands before that.
 */
export const useLostGridFocus = (gridPage: number | null) => {
  const [focusedPage, setFocusedPage] = useState<number | null>(null);
  // Also called by the control that takes over: a dropped grid never reports
  // that the focus left it.
  const clearLostFocus = useCallback(() => setFocusedPage(null), []);

  return {
    focusLost:
      Platform.OS === "android" &&
      focusedPage !== null &&
      focusedPage !== gridPage,
    gridFocusProps: {
      onFocusCapture: () => setFocusedPage(gridPage),
      onFocusLeave: clearLostFocus,
    },
    clearLostFocus,
  };
};
