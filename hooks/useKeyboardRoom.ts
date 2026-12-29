import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type ViewInstance,
} from "react-native";
import { SETTINGS_KEYBOARD_GAP } from "@/constants/Settings";
import { measureInWindow } from "@/utils/cast/measureInWindow";
import { scrollAboveKeyboard } from "@/utils/scrollAboveKeyboard";

export interface KeyboardRoom {
  /** 0 while the keyboard is down. */
  readonly keyboardHeight: number;
  /** Scrolls until the keyboard no longer covers the view. */
  readonly show: (view: ViewInstance | null) => void;
}

/** What the page around a field offers it; a page without it stays still. */
export const KeyboardRoomContext = createContext<KeyboardRoom>({
  keyboardHeight: 0,
  show: () => {},
});

/**
 * The app draws edge to edge, so nothing resizes for the keyboard: the page
 * adds `keyboardHeight` under its content, or its last fields could not be
 * scrolled above it.
 */
export function useKeyboardRoom() {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const offsetRef = useRef(0);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (event) =>
      setKeyboardHeight(event.endCoordinates.height),
    );
    const hidden = Keyboard.addListener("keyboardDidHide", () =>
      setKeyboardHeight(0),
    );
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  const show = useCallback(async (target: ViewInstance | null) => {
    const page = scrollRef.current;
    const [view, scroll, content] = await Promise.all([
      measureInWindow(target),
      measureInWindow(page?.getNativeScrollRef() ?? null),
      measureInWindow(page?.getInnerViewRef() ?? null),
    ]);
    // Read last: the keyboard can go down while the views are measured.
    const keyboardTop = Keyboard.metrics()?.screenY;
    if (!view || !scroll || !content || keyboardTop === undefined) return;
    const y = scrollAboveKeyboard({
      view,
      scroll,
      content,
      offset: offsetRef.current,
      keyboardTop,
      gap: SETTINGS_KEYBOARD_GAP,
    });
    if (y !== null) scrollRef.current?.scrollTo({ y, animated: true });
  }, []);

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offsetRef.current = event.nativeEvent.contentOffset.y;
    },
    [],
  );

  const room = useMemo<KeyboardRoom>(
    () => ({ keyboardHeight, show }),
    [keyboardHeight, show],
  );
  return { scrollRef, onScroll, room };
}
