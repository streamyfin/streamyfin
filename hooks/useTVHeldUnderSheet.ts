import { useState } from "react";
import { Platform } from "react-native";

/**
 * What a TV page shows, held still from the moment a sheet opens over it until
 * the page has the focus back.
 *
 * When the button that had the focus leaves the page while tvOS is still closing
 * the sheet, the focus goes to the tab bar instead of coming back to the page.
 * The route is gone from the navigation state well before that ends, and the
 * focus coming back is the only sign of it that reaches JS. Android TV has no
 * such closing to wait for.
 *
 * Give `onFocus` and `onBlur` to the page's outermost view: focus events bubble
 * up to it.
 */
export function useTVHeldUnderSheet<T>(latest: T, sheetOpen: boolean) {
  const [held, setHeld] = useState(latest);
  const [covered, setCovered] = useState(false);
  const [refocused, setRefocused] = useState(false);

  if (sheetOpen && !covered && Platform.OS === "ios") {
    setCovered(true);
    setRefocused(false);
  }
  // In either order: Menu closes the sheet natively, and the focus can be back
  // before JS hears that the sheet is gone.
  if (covered && !sheetOpen && refocused) setCovered(false);
  if (!covered && !sheetOpen && held !== latest) setHeld(latest);

  return {
    shown: covered ? held : latest,
    onFocus: () => {
      if (covered) setRefocused(true);
    },
    onBlur: () => {
      if (covered) setRefocused(false);
    },
  };
}
