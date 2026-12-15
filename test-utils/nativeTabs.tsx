import type { ReactNode } from "react";
import { NativeTabContentContext } from "@/hooks/useSafeAreaInsets";

/** Renders its children as a screen of the native tab navigator. */
export const UnderNativeTabs = ({ children }: { children: ReactNode }) => (
  <NativeTabContentContext.Provider value>
    {children}
  </NativeTabContentContext.Provider>
);
