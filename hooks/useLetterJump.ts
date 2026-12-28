import { useCallback, useState } from "react";

/**
 * The letter a list sorted by name was last sent to. A letter is a place in one
 * list, so it is remembered with the list's `scope` (its tab, filters and sort)
 * and only counts while that is the same: another list opens at its top.
 *
 * `serial` tells one jump from the next, the same letter again included: that
 * is the way back to the first of its titles.
 */
export const useLetterJump = (scope = "") => {
  const [jump, setJump] = useState<{
    letter: string;
    scope: string;
    serial: number;
  } | null>(null);

  const jumpTo = useCallback(
    (letter: string) =>
      setJump((previous) => ({
        letter,
        scope,
        serial: (previous?.serial ?? 0) + 1,
      })),
    [scope],
  );

  return {
    letter: jump?.scope === scope ? jump.letter : null,
    serial: jump?.serial ?? 0,
    jumpTo,
  };
};
