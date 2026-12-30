import type { BottomSheetModalProps } from "@gorhom/bottom-sheet";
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
import type { BottomSheetModal } from "@/components/common/BottomSheetModal";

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
  /** Returns what closes this sheet, and does nothing once another took over. */
  showModal: (content: ReactNode, options?: ModalOptions) => () => void;
  hideModal: () => void;
  isVisible: boolean;
  modalState: GlobalModalState;
  modalRef: React.RefObject<BottomSheetModal | null>;
  /**
   * What the sheet reports, for <GlobalModal> to pass on with that sheet's
   * `sheetKey`: some of it comes once the sheet is gone.
   */
  onSheetAnimate: (key: number, toIndex: number) => void;
  onSheetChange: (key: number, index: number) => void;
  onSheetDismiss: (key: number) => void;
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
  showModal: () => () => {},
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
  // Moves on each time a request ends, so what React still has to run and what
  // the library still has to say for that one can be told apart.
  const sheetKey = useRef(0);
  // Which showModal came last: the sheet up, or the one waiting, is its own.
  const lastRequest = useRef(0);

  // Safe on a sheet already leaving. A finger can catch that one and put it
  // back up without a word from the library, so it is asked again each time.
  const dismissSheet = useCallback(() => {
    phase.current = "closing";
    modalRef.current?.dismiss();
  }, []);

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

  const showModal = useCallback(
    (content: ReactNode, options?: ModalOptions) => {
      const request = ++lastRequest.current;
      const close = () => {
        if (request === lastRequest.current) hideModal();
      };
      setIsVisible(true);
      closeOnceUp.current = false;
      if (phase.current === "closing") {
        waiting.current = { content, options };
        dismissSheet();
        return close;
      }
      setModalState({ content, options, sheetKey: sheetKey.current });
      return close;
    },
    [dismissSheet, hideModal],
  );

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
    (key: number, toIndex: number) => {
      if (key !== sheetKey.current) return;
      if (toIndex === -1) phase.current = "closing";
      else markUp();
    },
    [markUp],
  );

  // When JS is busy for the whole opening, or animations are turned off, the
  // library drops onAnimate and only reports the end of it. Without this the
  // sheet would stay "rising" for good and never close.
  const onSheetChange = useCallback(
    (key: number, index: number) => {
      if (key === sheetKey.current && index !== -1) markUp();
    },
    [markUp],
  );

  const onSheetDismiss = useCallback((key: number) => {
    // Asked to dismiss a sheet that has just closed, the library reports it
    // twice, the second time with the next one already on its way.
    if (key !== sheetKey.current) return;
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
