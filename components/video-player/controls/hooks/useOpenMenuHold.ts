import { requireOptionalNativeModule } from "expo";
import { useEffect } from "react";
import { Platform } from "react-native";
import { CONTROLS_CONSTANTS } from "../constants";

/** Declared optional: the JS may run on a build that does not have it. */
type OpenMenuModule = { hasOpenMenu?: () => Promise<boolean> };

/**
 * Holds the controls while one of their menus is open on an iPhone or an iPad.
 * The system draws those menus and never says when they open or close, so it
 * is asked, for as long as the delay may run (`active`).
 */
export const useOpenMenuHold = (
  active: boolean,
  holdControls: () => () => void,
) => {
  useEffect(() => {
    if (!active || Platform.OS !== "ios" || Platform.isTV) return;
    const native = requireOptionalNativeModule<OpenMenuModule>("MpvPlayer");
    if (typeof native?.hasOpenMenu !== "function") return;
    const { hasOpenMenu } = native;

    let stopped = false;
    let release: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout>;

    const look = async () => {
      const open = await hasOpenMenu().catch(() => false);
      if (stopped) return;
      if (open) {
        release ??= holdControls();
      } else {
        release?.();
        release = undefined;
      }
      timer = setTimeout(look, CONTROLS_CONSTANTS.MENU_LOOK_INTERVAL);
    };
    look();

    return () => {
      stopped = true;
      clearTimeout(timer);
      release?.();
    };
  }, [active, holdControls]);
};
