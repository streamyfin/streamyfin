import { useFocusEffect } from "expo-router";
import { type ForwardedRef, useCallback, useRef, useState } from "react";
import { Platform, type ViewInstance } from "react-native";
import { requestTVFocus } from "@/utils/requestTVFocus";

// Allow for the native stack's 150 ms fade after JS navigation refocuses.
const ANDROID_FOCUS_RESTORE_DELAY_MS = 300;

/**
 * Hands the focus back to the control that opened a TV modal route.
 *
 * Keep the Pressable mounted. On Android TV a replacement can draw the focus
 * ring yet receive no Select. Android requests focus when hasTVPreferredFocus
 * turns true, so clear it on each push and raise it after the modal fades.
 * tvOS keeps the imperative request on the next frame.
 *
 * Attach `openerRef` and `hasTVPreferredFocus` to the opener. Keep any
 * forwarded ref stable. Call `armFocusRestore` only for a press that pushes
 * a modal route, or the next screen focus will trigger a stray restore.
 */
export function useTVModalFocusRestore(
  forwardedRef?: ForwardedRef<ViewInstance>,
  hasTVPreferredFocus = false,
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
  const [restoreFocus, setRestoreFocus] = useState<boolean>();

  useFocusEffect(
    useCallback(() => {
      if (!armed.current) return;
      if (Platform.OS === "android") {
        // Stay armed if another route takes focus before the timer fires.
        const timer = setTimeout(() => {
          armed.current = false;
          setRestoreFocus(true);
        }, ANDROID_FOCUS_RESTORE_DELAY_MS);
        return () => clearTimeout(timer);
      }
      const frame = requestAnimationFrame(() => {
        armed.current = false;
        requestTVFocus(node.current);
      });
      return () => cancelAnimationFrame(frame);
      // The dependencies must stay empty: a changing one re-runs this while the
      // screen is still focused and consumes the restore as the modal mounts.
    }, []),
  );

  const armFocusRestore = useCallback(() => {
    armed.current = true;
    if (Platform.OS === "android") setRestoreFocus(false);
  }, []);

  return {
    openerRef,
    armFocusRestore,
    hasTVPreferredFocus: restoreFocus ?? hasTVPreferredFocus,
  };
}
