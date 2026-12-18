import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
} from "react";
import { Platform } from "react-native";
import type { IntroSheetRef } from "@/components/IntroSheet";

// The intro is a mobile BottomSheetModal: on TV neither the module nor the
// component is loaded, and useIntroSheet gets no-ops instead of a throw.
const IntroSheet = Platform.isTV
  ? null
  : require("@/components/IntroSheet").IntroSheet;

interface IntroSheetContextType {
  showIntro: () => void;
  hideIntro: () => void;
}

const IntroSheetContext = createContext<IntroSheetContextType | undefined>(
  undefined,
);

export const useIntroSheet = () => {
  const context = useContext(IntroSheetContext);
  if (!context) {
    throw new Error("useIntroSheet must be used within IntroSheetProvider");
  }
  return context;
};

const TV_VALUE: IntroSheetContextType = {
  showIntro: () => {},
  hideIntro: () => {},
};

interface IntroSheetProviderProps {
  children: ReactNode;
}

export const IntroSheetProvider: React.FC<IntroSheetProviderProps> = ({
  children,
}) => {
  if (Platform.isTV || !IntroSheet) {
    return (
      <IntroSheetContext.Provider value={TV_VALUE}>
        {children}
      </IntroSheetContext.Provider>
    );
  }
  return <IntroSheetProviderMobile>{children}</IntroSheetProviderMobile>;
};

const IntroSheetProviderMobile: React.FC<IntroSheetProviderProps> = ({
  children,
}) => {
  const sheetRef = useRef<IntroSheetRef>(null);

  const showIntro = useCallback(() => {
    sheetRef.current?.present();
  }, []);

  const hideIntro = useCallback(() => {
    sheetRef.current?.dismiss();
  }, []);

  const value = {
    showIntro,
    hideIntro,
  };

  return (
    <IntroSheetContext.Provider value={value}>
      {children}
      <IntroSheet ref={sheetRef} />
    </IntroSheetContext.Provider>
  );
};
