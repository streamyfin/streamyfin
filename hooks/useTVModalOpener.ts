import type { ForwardedRef } from "react";
import type { ViewInstance } from "react-native";
import { useTVModalFocusRestore } from "@/hooks/useTVModalFocusRestore";
import { pressAsOpener } from "@/utils/tvModalOpener";

/**
 * The props a control needs to get the focus back after a TV modal route it
 * opened closes. Keep the Pressable mounted and give it these props.
 * A press arms the control only if it pushes a modal route through
 * useTVOptionModal or useTVSubtitleModal, see utils/tvModalOpener.ts. `ref`
 * must be stable: an inline callback ref detaches and attaches on every render.
 */
export function useTVModalOpener({
  onPress,
  ref,
  hasTVPreferredFocus,
}: {
  onPress: () => void;
  ref?: ForwardedRef<ViewInstance>;
  hasTVPreferredFocus?: boolean;
}) {
  const restore = useTVModalFocusRestore(ref, hasTVPreferredFocus);
  return {
    ref: restore.openerRef,
    hasTVPreferredFocus: restore.hasTVPreferredFocus,
    onPress: () => pressAsOpener(restore.armFocusRestore, onPress),
  };
}
