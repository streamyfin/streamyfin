import { useFocusEffect } from "expo-router";
import { type RefObject, useCallback, useRef, useState } from "react";
import { Platform, type ViewInstance } from "react-native";
import { requestTVFocus } from "@/utils/requestTVFocus";

/**
 * Hands the focus back to the control that opened a TV modal route.
 *
 * Android TV moves the focus to the tab bar while the modal is open and refuses
 * a requestTVFocus on the existing opener when it closes.
 * hasTVPreferredFocus is only honored at mount, so on Android the opener
 * remounts once the pop has finished and the screen has its focus back. tvOS
 * keeps the imperative request.
 *
 * Call `armFocusRestore` right before pushing the modal route. Put `focusKey`
 * as the React key and `hasTVPreferredFocus` on the opener, and attach
 * `openerRef` to it.
 */
export function useTVModalFocusRestore(
  openerRef: RefObject<ViewInstance | null>,
) {
  const armed = useRef(false);
  const [focusEpoch, setFocusEpoch] = useState(0);

  useFocusEffect(
    useCallback(() => {
      if (!armed.current) return;
      if (Platform.OS === "android") {
        // A blur before the idle task runs cancels it, and the focus that comes
        // back schedules it again, so the flag stays armed until it fires.
        const task = requestIdleCallback(() => {
          armed.current = false;
          setFocusEpoch((epoch) => epoch + 1);
        });
        return () => cancelIdleCallback(task);
      }
      armed.current = false;
      const frame = requestAnimationFrame(() =>
        requestTVFocus(openerRef.current),
      );
      return () => cancelAnimationFrame(frame);
    }, [openerRef]),
  );

  const armFocusRestore = useCallback(() => {
    armed.current = true;
  }, []);

  return {
    armFocusRestore,
    focusKey: focusEpoch,
    hasTVPreferredFocus: focusEpoch > 0,
  };
}
