import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/**
 * Android keyboard height for edge-to-edge layouts.
 *
 * Android TV does not resize the window when the keyboard opens: the
 * keyboard simply covers the bottom of the layout, so a sheet must pad
 * itself by this height. Verified on device - without the padding the
 * password sheet sat behind the keyboard. Do not treat the padding as
 * a double shift alongside a window resize; there is no resize.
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
