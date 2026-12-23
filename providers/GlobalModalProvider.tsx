import type { BottomSheetModal } from "@gorhom/bottom-sheet";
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
  backgroundStyle?: object;
  handleIndicatorStyle?: object;
}

interface GlobalModalState {
  content: ReactNode | null;
  options?: ModalOptions;
  /** One per opening: the sheet is a new one each time. */
  sheetKey: number;
}

/**
 * Where the sheet itself stands, which lags behind what the app asked for.
 *
 * - `down`: nothing is presented.
 * - `rising`: presented, but not moving yet. The library cannot dismiss it: it
 *   would never open again.
 * - `up`: on its way up, or up.
 * - `closing`: on its way down. What is asked for now waits until it is gone.
 */
type SheetPhase = "down" | "rising" | "up" | "closing";

interface GlobalModalContextType {
  showModal: (content: ReactNode, options?: ModalOptions) => void;
  hideModal: () => void;
  isVisible: boolean;
  modalState: GlobalModalState;
  modalRef: React.RefObject<BottomSheetModal | null>;
  /** What the sheet reports, for <GlobalModal> to pass on. */
  onSheetAnimate: (fromIndex: number, toIndex: number) => void;
  onSheetChange: (index: number) => void;
  onSheetDismiss: () => void;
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
  modalState: { content: null, sheetKey: 0 },
  modalRef: { current: null },
  onSheetAnimate: () => {},
  onSheetChange: () => {},
  onSheetDismiss: () => {},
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
    sheetKey: 0,
  });
  const [isVisible, setIsVisible] = useState(false);
  const modalRef = useRef<BottomSheetModal>(null);
  const phase = useRef<SheetPhase>("down");
  // Asked for while the sheet was closing: shown once it is gone.
  const waiting = useRef<Pick<GlobalModalState, "content" | "options">>(null);
  // Closed before it could be: dismissed as soon as it moves.
  const closeOnceUp = useRef(false);
  // Moves on each time a request ends, so what React still has to run for that
  // one can tell it is over.
  const sheetKey = useRef(0);

  // Safe on a sheet already leaving. A finger can catch that one and put it
  // back up without a word from the library, so it is asked again each time.
  const dismissSheet = useCallback(() => {
    phase.current = "closing";
    modalRef.current?.dismiss();
  }, []);

  const showModal = useCallback(
    (content: ReactNode, options?: ModalOptions) => {
      setIsVisible(true);
      closeOnceUp.current = false;
      if (phase.current === "closing") {
        waiting.current = { content, options };
        dismissSheet();
        return;
      }
      setModalState({ content, options, sheetKey: sheetKey.current });
    },
    [dismissSheet],
  );

  const hideModal = useCallback(() => {
    setIsVisible(false);
    waiting.current = null;
    if (phase.current === "down") {
      const nextKey = ++sheetKey.current;
      setModalState((state) =>
        state.content ? { content: null, sheetKey: nextKey } : state,
      );
    } else if (phase.current === "rising") {
      closeOnceUp.current = true;
    } else {
      // The content stays as it is until the sheet is gone. Drawing the sheet
      // again as it closes can put it back in the portal, closed, after the
      // library took it out: the next tap then finds it there and opens nothing.
      dismissSheet();
    }
  }, [dismissSheet]);

  useEffect(() => {
    if (!modalState.content || !modalRef.current) return;
    if (phase.current !== "down" || modalState.sheetKey !== sheetKey.current) {
      return;
    }
    phase.current = "rising";
    modalRef.current.present();
  }, [modalState]);

  const markUp = useCallback(() => {
    if (phase.current !== "rising") return;
    phase.current = "up";
    if (closeOnceUp.current) dismissSheet();
  }, [dismissSheet]);

  const onSheetAnimate = useCallback(
    (_fromIndex: number, toIndex: number) => {
      if (toIndex === -1) phase.current = "closing";
      else markUp();
    },
    [markUp],
  );

  // When JS is busy for the whole opening, the library drops onAnimate and only
  // reports the end of it. Without this the sheet would stay "rising" for good
  // and never close.
  const onSheetChange = useCallback(
    (index: number) => {
      if (index !== -1) markUp();
    },
    [markUp],
  );

  const onSheetDismiss = useCallback(() => {
    // Asked to dismiss a sheet that has just closed, the library reports it
    // twice, the second time with the next one already on its way.
    if (phase.current === "down" || phase.current === "rising") return;
    phase.current = "down";
    const next = waiting.current;
    waiting.current = null;
    if (!next) setIsVisible(false);
    setModalState({ content: null, ...next, sheetKey: ++sheetKey.current });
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
    () => ({
      showModal,
      hideModal,
      isVisible,
      modalState,
      modalRef,
      onSheetAnimate,
      onSheetChange,
      onSheetDismiss,
    }),
    [
      showModal,
      hideModal,
      isVisible,
      modalState,
      onSheetAnimate,
      onSheetChange,
      onSheetDismiss,
    ],
  );

  return (
    <GlobalModalContext.Provider value={value}>
      {children}
    </GlobalModalContext.Provider>
  );
};

export type { GlobalModalContextType, ModalOptions };
