import { useCallback, useState } from "react";

/** Where a list stands: from a letter on, or from its own top. */
interface Place {
  letter: string | null;
  /**
   * Tells one jump from the next, the same letter again included: that is the
   * way back to the first of its titles.
   */
  serial: number;
}

/**
 * The letter a list sorted by name was last sent to. A letter is a place in one
 * list, which `scope` names (its tab, filters and sort): another list opens at
 * its top, and so does this one on the way back to it.
 */
export const useLetterJump = (scope = "") => {
  const [jump, setJump] = useState({
    scope,
    here: { letter: null, serial: 0 } as Place,
    /** The last place that was reached, for when `here` cannot be. */
    back: { letter: null, serial: 0 } as Place,
    failures: 0,
  });
  if (jump.scope !== scope) {
    const top = { letter: null, serial: jump.here.serial + 1 };
    setJump({ ...jump, scope, here: top, back: top });
  }

  const jumpTo = useCallback(
    /** `isLanding`: the last jump is still on its way, so not a place to go back to. */
    (letter: string, isLanding = false) =>
      setJump((previous) => ({
        ...previous,
        here: { letter, serial: previous.here.serial + 1 },
        back: isLanding ? previous.back : previous.here,
      })),
    [],
  );

  /** For a letter that cannot be loaded. A second one in a row goes to the top. */
  const goBack = useCallback(
    () =>
      setJump((previous) => ({
        ...previous,
        here: previous.back,
        back: { letter: null, serial: previous.back.serial },
        failures: previous.failures + 1,
      })),
    [],
  );

  return {
    letter: jump.scope === scope ? jump.here.letter : null,
    serial: jump.here.serial,
    failures: jump.failures,
    jumpTo,
    goBack,
  };
};
