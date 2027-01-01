import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";

/** Keeps the controls up until the function it returns is called. */
type HoldControls = () => () => void;

const ControlsHoldContext = createContext<HoldControls>(() => () => {});

export const ControlsHoldProvider = ControlsHoldContext.Provider;

/**
 * For whatever opens from the player's controls (a menu, a sheet, a slider
 * under a finger): call what this returns with true as it opens and false once
 * it is closed, and the controls do not leave meanwhile. They let go on their
 * own when the caller unmounts.
 *
 * Nothing renders again on purpose: iOS greys out an open menu when the button
 * behind it is drawn again.
 */
export const useControlsHold = () => {
  const holdControls = useContext(ControlsHoldContext);
  const release = useRef<(() => void) | null>(null);

  const setHeld = useCallback(
    (held: boolean) => {
      if (held) {
        release.current ??= holdControls();
      } else {
        release.current?.();
        release.current = null;
      }
    },
    [holdControls],
  );

  useEffect(() => () => setHeld(false), [setHeld]);

  return setHeld;
};
