import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetModal,
} from "@gorhom/bottom-sheet";
import { type PropsWithChildren, useCallback, useEffect } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { SHEET_MAX_HEIGHT_RATIO } from "@/constants/Values";
import { usePanelReserve } from "@/hooks/usePanelReserve";
import { useGlobalModal } from "@/providers/GlobalModalProvider";

/** The page's width, as for the sheets the pages mount themselves (PageSheets): the panel would cover the sheet's end. */
const BesidePanel = ({ children }: PropsWithChildren) => (
  <View
    testID='global-modal-page'
    pointerEvents='box-none'
    style={{
      position: "absolute",
      top: 0,
      bottom: 0,
      start: 0,
      end: usePanelReserve(),
    }}
  >
    {children}
  </View>
);

/**
 * GlobalModal Component
 *
 * This component renders a global bottom sheet modal that can be controlled
 * from anywhere in the app using the useGlobalModal hook.
 *
 * Place this component at the root level of your app (in _layout.tsx)
 * after BottomSheetModalProvider.
 */
export const GlobalModal = () => {
  const { hideModal, modalState, modalRef, isVisible } = useGlobalModal();
  // Derived here rather than passed in by callers: this component re-renders on
  // rotation, so a sheet that is already open follows the new window height.
  const { height: windowHeight } = useWindowDimensions();
  const maxDynamicContentSize = windowHeight * SHEET_MAX_HEIGHT_RATIO;

  useEffect(() => {
    if (isVisible && modalState.content) {
      modalRef.current?.present();
    }
  }, [isVisible, modalState.content, modalRef]);

  const handleSheetChanges = useCallback(
    (index: number) => {
      if (index === -1) {
        hideModal();
      }
    },
    [hideModal],
  );

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
      />
    ),
    [],
  );

  const defaultOptions = {
    enableDynamicSizing: true,
    enablePanDownToClose: true,
    enableContentPanningGesture: true,
    backgroundStyle: {
      backgroundColor: "#171717",
    },
    handleIndicatorStyle: {
      backgroundColor: "white",
    },
  };

  // Merge default options with provided options
  const modalOptions = { ...defaultOptions, ...modalState.options };

  return (
    <BottomSheetModal
      ref={modalRef}
      containerComponent={
        Platform.OS === "ios" && Platform.isPad ? BesidePanel : undefined
      }
      enableDynamicSizing={modalOptions.enableDynamicSizing}
      maxDynamicContentSize={maxDynamicContentSize}
      onChange={handleSheetChanges}
      backdropComponent={renderBackdrop}
      handleIndicatorStyle={modalOptions.handleIndicatorStyle}
      backgroundStyle={modalOptions.backgroundStyle}
      enablePanDownToClose={modalOptions.enablePanDownToClose}
      enableContentPanningGesture={modalOptions.enableContentPanningGesture}
      enableDismissOnClose
      // Left at gorhom's defaults on purpose. `adjustResize` only means
      // something when the window actually resizes for the keyboard, and this
      // app draws edge to edge, so it never does — setting it drove the sheet
      // down behind the keyboard instead. Sheets with inputs scroll their own
      // content out of the way (see CustomHeaderSheet).
      keyboardBlurBehavior='restore'
      stackBehavior='push'
      style={{ zIndex: 1000 }}
    >
      {modalState.content}
    </BottomSheetModal>
  );
};
