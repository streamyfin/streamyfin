import { View } from "react-native";

type PanEnd = (event: { translationY: number; velocityY: number }) => void;
let panEnd: PanEnd = () => {};

/** The finger lifts: how far it went down (negative is up), and how fast. */
export const endPan = (translationY: number, velocityY = 0) =>
  panEnd({ translationY, velocityY });

const pan = {
  activeOffsetX: () => pan,
  activeOffsetY: () => pan,
  failOffsetY: () => pan,
  onBegin: () => pan,
  onUpdate: () => pan,
  onEnd: (listener: PanEnd) => {
    panEnd = listener;
    return pan;
  },
  runOnJS: () => pan,
};

/** `react-native-gesture-handler`, with a pan gesture only `endPan()` fires. */
export const gestureHandlerModule = {
  GestureDetector: ({ children }: { children: unknown }) => children,
  Gesture: {
    Pan: () => pan,
  },
  Pressable: View,
  // RoundButton presses through the legacy component since gesture handler 3.
  LegacyPressable: View,
};
