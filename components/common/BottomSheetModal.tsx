import {
  type BottomSheetModalProps,
  // biome-ignore lint/style/noRestrictedImports: the one place that wraps it
  BottomSheetModal as LibraryBottomSheetModal,
} from "@gorhom/bottom-sheet";
import type { Ref } from "react";
import { Platform } from "react-native";

export type BottomSheetModal = LibraryBottomSheetModal;

/**
 * The library's `BottomSheetModal`, with its content open to VoiceOver.
 *
 * The library makes the whole sheet one accessibility element. iOS then hides
 * everything inside it, so none of its controls can be reached.
 * https://reactnative.dev/docs/accessibility#accessible
 */
export const BottomSheetModal = (
  props: BottomSheetModalProps & { ref?: Ref<BottomSheetModal> },
) => (
  <LibraryBottomSheetModal
    accessible={Platform.OS === "ios" && !Platform.isTV ? false : undefined}
    {...props}
  />
);
