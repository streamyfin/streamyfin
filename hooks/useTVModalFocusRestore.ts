import { useFocusEffect } from "expo-router";
import { type ForwardedRef, useCallback, useRef, useState } from "react";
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
 * Call `armFocusRestore` right before pushing the modal route, and only for a
 * press that does push one: an armed opener remounts with the preferred focus
 * the next time its screen regains the focus. Put `focusKey` as the React key
 * and `hasTVPreferredFocus` on the opener, and attach `openerRef` to it.
 * `forwardedRef` is the ref a caller passed to the opener, kept in step, and
 * must be stable. `hasTVPreferredFocus` stays true after the first restore,
 * which is safe only because the remount path is Android only: on tvOS the
 * prop would ask for the focus again on every layout.
 */
export function useTVModalFocusRestore(
  forwardedRef?: ForwardedRef<ViewInstance>,
) {
  const node = useRef<ViewInstance | null>(null);
  const openerRef = useCallback(
    (instance: ViewInstance | null) => {
      node.current = instance;
      if (typeof forwardedRef === "function") forwardedRef(instance);
      else if (forwardedRef) forwardedRef.current = instance;
    },
    [forwardedRef],
  );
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
      const frame = requestAnimationFrame(() => {
        armed.current = false;
        requestTVFocus(node.current);
      });
      return () => cancelAnimationFrame(frame);
      // The dependencies must stay empty: a changing one re-runs this while the
      // screen is still focused and remounts the opener as the modal mounts.
    }, []),
  );

  const armFocusRestore = useCallback(() => {
    armed.current = true;
  }, []);

  return {
    openerRef,
    armFocusRestore,
    focusKey: focusEpoch,
    hasTVPreferredFocus: focusEpoch > 0,
  };
}
