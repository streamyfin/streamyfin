import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/**
 * Android keyboard height for edge-to-edge layouts.
 *
 * Subscribe while the owning component is mounted, even when its modal is
 * hidden: KeyboardAvoidingView cannot reconstruct a keyboard that was already
 * open when it mounted, but these modals open while a sign-in field still has
 * the keyboard up.
 */
export function useAndroidKeyboardHeight(): number {
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    if (Platform.OS !== "android") return;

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

  return Platform.OS === "android" ? keyboardHeight : 0;
}
