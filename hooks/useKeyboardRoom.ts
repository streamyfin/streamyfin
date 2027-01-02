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

const KEYBOARD_DOWN = { height: 0, covered: 0 };

/**
 * The app draws edge to edge, so nothing resizes for the keyboard: the page
 * adds `keyboardPadding` under its content, or its last fields could not be
 * scrolled above it.
 *
 * It is what the keyboard covers of the page, and not the keyboard's height:
 * the tabs under the page are behind the keyboard too. iOS draws the page
 * under them, and keeps their room by itself: `systemBottomInset`.
 */
export function useKeyboardRoom(systemBottomInset = 0) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const offsetRef = useRef(0);
  const [keyboard, setKeyboard] = useState(KEYBOARD_DOWN);
  const keyboardHeight = keyboard.height;

  useEffect(() => {
    // The keyboard can go, or change, while the page is measured.
    let latest = 0;
    const shown = Keyboard.addListener("keyboardDidShow", async (event) => {
      const { height, screenY } = event.endCoordinates;
      const change = ++latest;
      const page = await measureInWindow(
        scrollRef.current?.getNativeScrollRef() ?? null,
      );
      if (change !== latest) return;
      const covered = page ? page.y + page.height - screenY : height;
      setKeyboard({ height, covered });
    });
    const hidden = Keyboard.addListener("keyboardDidHide", () => {
      latest++;
      setKeyboard(KEYBOARD_DOWN);
    });
    return () => {
      latest++;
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
  const keyboardPadding = Math.max(0, keyboard.covered - systemBottomInset);
  return { scrollRef, onScroll, room, keyboardPadding };
}
