import { useState } from "react";
import { Platform } from "react-native";

/**
 * What a TV page shows, held still from the moment a sheet opens over it until
 * the page has the focus back.
 *
 * tvOS closes the page along with the sheet when the button that had the focus
 * leaves the page while the sheet is still closing. The route is gone from the
 * navigation state well before that ends, and the focus coming back is the only
 * sign of it that reaches JS. Android TV has no such closing to wait for.
 *
 * Give `onFocus` to the page's outermost view: focus events bubble up to it.
 */
export function useTVHeldUnderSheet<T>(latest: T, sheetOpen: boolean) {
  const [held, setHeld] = useState(latest);
  const [covered, setCovered] = useState(false);

  if (sheetOpen && !covered && Platform.OS === "ios") setCovered(true);
  if (!covered && !sheetOpen && held !== latest) setHeld(latest);

  return {
    shown: covered ? held : latest,
    onFocus: () => {
      if (!sheetOpen) setCovered(false);
    },
  };
}
