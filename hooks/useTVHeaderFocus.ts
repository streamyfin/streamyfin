import { createRef, type RefObject, useEffect, useRef } from "react";
import { Platform, type ViewInstance } from "react-native";
import { requestTVFocus } from "@/utils/requestTVFocus";

type RowRef = RefObject<ViewInstance | null>;

/**
 * Keeps the TV focus in a header editor when the row that has it goes. Left
 * alone, the focus engine picks a row of its own, often far up the page.
 *
 * An editor keys its headers by their place. The next header then moves into
 * the rows of the one that went, and only the last rows leave the page: the
 * row that takes the focus stays where it is. Keyed by header, it would move
 * up with the rows above it gone, off the screen, where nothing scrolls to it.
 */
export function useTVHeaderFocus(count: number) {
  const addRef = useRef<ViewInstance>(null);
  const places = useRef<RowRef[]>([]);
  /** The first row of the header at this place. */
  const headerRef = (place: number): RowRef => {
    places.current[place] ??= createRef<ViewInstance>();
    return places.current[place];
  };

  // With no header left, Add preset moves up by all their rows. tvOS scrolls to
  // a row as it gets the focus, not as it moves: it has to be asked for there.
  const leftNone = useRef(false);
  useEffect(() => {
    const asked = leftNone.current;
    leftNone.current = false;
    if (count > 0 || !asked) return;
    const frame = requestAnimationFrame(() => requestTVFocus(addRef.current));
    return () => cancelAnimationFrame(frame);
  }, [count]);

  /** Call as a header is removed. Without a place, every header goes. */
  const leaveHeader = (place?: number) => {
    const left = place === undefined ? 0 : count - 1;
    if (place !== undefined && left > 0) {
      requestTVFocus(headerRef(Math.min(place, left - 1)).current);
    } else if (Platform.OS === "ios") {
      leftNone.current = true;
    } else {
      requestTVFocus(addRef.current);
    }
  };

  return { addRef, headerRef, leaveHeader };
}
