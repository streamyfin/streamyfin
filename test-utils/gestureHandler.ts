import { View } from "react-native";

interface PanEvent {
  translationX: number;
  translationY: number;
  velocityX: number;
  velocityY: number;
}
type PanListener = (event: PanEvent, success: boolean) => void;

const makePan = () => {
  const listeners: Partial<Record<"start" | "update" | "end", PanListener>> =
    {};
  let on = true;
  const pan = {
    /** False for a pan turned off, which leaves the finger alone. */
    fire: (moment: keyof typeof listeners, event: Partial<PanEvent>) => {
      if (!on) return false;
      listeners[moment]?.(
        {
          translationX: 0,
          translationY: 0,
          velocityX: 0,
          velocityY: 0,
          ...event,
        },
        true,
      );
      return true;
    },
    activeOffsetX: () => {
      sidePan = pan;
      return pan;
    },
    activeOffsetY: () => {
      verticalPan = pan;
      return pan;
    },
    failOffsetX: () => pan,
    failOffsetY: () => pan,
    enabled: (enabled: boolean) => {
      on = enabled;
      return pan;
    },
    onBegin: () => pan,
    onStart: (listener: PanListener) => {
      listeners.start = listener;
      return pan;
    },
    onUpdate: (listener: PanListener) => {
      listeners.update = listener;
      return pan;
    },
    onEnd: (listener: PanListener) => {
      listeners.end = listener;
      return pan;
    },
    runOnJS: () => pan,
  };
  return pan;
};

type Pan = ReturnType<typeof makePan>;
/** The last one drawn of each: the pan that waits for a move that way. */
let sidePan: Pan | null = null;
let verticalPan: Pan | null = null;

/** The finger lifts: how far it went down (negative is up), and how fast. */
export const endPan = (translationY: number, velocityY = 0) =>
  verticalPan?.fire("end", { translationY, velocityY });

/**
 * The finger is down and went this far to the right (negative is left).
 * Android counts from where the pan starts, so that first event says 0.
 * False when no pan took the finger: lifting it then presses what is under it.
 */
export const moveSidePan = (translationX: number): boolean => {
  const taken = sidePan?.fire("start", {}) ?? false;
  sidePan?.fire("update", { translationX });
  return taken;
};

/** A whole swipe to the side: the finger goes this far, and lifts this fast. */
export const endSidePan = (translationX: number, velocityX = 0) => {
  moveSidePan(translationX);
  sidePan?.fire("end", { translationX, velocityX });
};

/** `react-native-gesture-handler`, with pans only the functions above fire. */
export const gestureHandlerModule = {
  GestureDetector: ({ children }: { children: unknown }) => children,
  Gesture: {
    Pan: makePan,
  },
  Pressable: View,
  // RoundButton presses through the legacy component since gesture handler 3.
  LegacyPressable: View,
};
