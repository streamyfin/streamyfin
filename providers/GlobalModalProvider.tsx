import type {
  BottomSheetModal,
  BottomSheetModalProps,
} from "@gorhom/bottom-sheet";
import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { BackHandler, Platform } from "react-native";

interface ModalOptions {
  enableDynamicSizing?: boolean;
  enablePanDownToClose?: boolean;
  /**
   * Off for content that has drags of its own (a reorderable list): the sheet
   * then moves by its handle only, and scrolling stays with the content.
   */
  enableContentPanningGesture?: boolean;
  /**
   * How the sheet makes room for the keyboard. It only does for a
   * BottomSheetTextInput: a plain field leaves it under the keyboard.
   */
  keyboardBehavior?: BottomSheetModalProps["keyboardBehavior"];
  backgroundStyle?: object;
  handleIndicatorStyle?: object;
}

interface GlobalModalState {
  content: ReactNode | null;
  options?: ModalOptions;
}

interface GlobalModalContextType {
  showModal: (content: ReactNode, options?: ModalOptions) => void;
  hideModal: () => void;
  isVisible: boolean;
  modalState: GlobalModalState;
  modalRef: React.RefObject<BottomSheetModal | null>;
}

const GlobalModalContext = createContext<GlobalModalContextType | undefined>(
  undefined,
);

export const useGlobalModal = () => {
  const context = useContext(GlobalModalContext);
  if (!context) {
    throw new Error("useGlobalModal must be used within GlobalModalProvider");
  }
  return context;
};

interface GlobalModalProviderProps {
  children: ReactNode;
}

// On TV <GlobalModal> is never mounted and TV consumers open modals via
// navigation: a pass-through with no-ops keeps useGlobalModal total.
const TV_VALUE: GlobalModalContextType = {
  showModal: () => {},
  hideModal: () => {},
  isVisible: false,
  modalState: { content: null },
  modalRef: { current: null },
};

export const GlobalModalProvider: React.FC<GlobalModalProviderProps> = ({
  children,
}) => {
  if (Platform.isTV) {
    return (
      <GlobalModalContext.Provider value={TV_VALUE}>
        {children}
      </GlobalModalContext.Provider>
    );
  }
  return <GlobalModalProviderMobile>{children}</GlobalModalProviderMobile>;
};

const GlobalModalProviderMobile: React.FC<GlobalModalProviderProps> = ({
  children,
}) => {
  const [modalState, setModalState] = useState<GlobalModalState>({
    content: null,
    options: undefined,
  });
  const [isVisible, setIsVisible] = useState(false);
  const modalRef = useRef<BottomSheetModal>(null);

  const showModal = useCallback(
    (content: ReactNode, options?: ModalOptions) => {
      setModalState({ content, options });
      setIsVisible(true);
    },
    [],
  );

  const hideModal = useCallback(() => {
    modalRef.current?.dismiss();
    setIsVisible(false);
    // Clear content after dismiss animation completes
    requestAnimationFrame(() => {
      setModalState({ content: null, options: undefined });
    });
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;

    const onBackPress = () => {
      if (isVisible) {
        hideModal();
        return true;
      }
      return false;
    };

    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      onBackPress,
    );

    return () => subscription.remove();
  }, [isVisible, hideModal]);

  const value = useMemo(
    () => ({ showModal, hideModal, isVisible, modalState, modalRef }),
    [showModal, hideModal, isVisible, modalState],
  );

  return (
    <GlobalModalContext.Provider value={value}>
      {children}
    </GlobalModalContext.Provider>
  );
};

export type { GlobalModalContextType, ModalOptions };
