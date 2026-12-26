import type { ReactNode } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

type Props = { width: number; height: number; children: ReactNode };

/** Renders its children as a tab's page of that size, whatever the window's. */
export const PageFrame = ({ width, height, children }: Props) => (
  <SafeAreaProvider
    initialMetrics={{
      frame: { x: 0, y: 0, width, height },
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
    }}
  >
    {children}
  </SafeAreaProvider>
);
