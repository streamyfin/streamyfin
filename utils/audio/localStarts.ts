import { LOCAL_START_POLL_MS } from "@/constants/Audio";

interface LocalStart {
  /** On performance.now(), which a change of the phone's clock does not move. */
  pressedAt: number;
  isWanted: () => boolean;
}

const reading = new Set<LocalStart>();

/**
 * Follows a play pressed here until the returned end is called: songs another client adds meanwhile wait for it, as
 * long as `isWanted` says nothing took its place.
 */
export const followLocalStart = (isWanted: () => boolean) => {
  const start = { pressedAt: performance.now(), isWanted };
  reading.add(start);
  return () => void reading.delete(start);
};

/** Waits for the play pressed here: false when it still reads what to play `timeoutMs` after its press. */
export const waitForLocalStarts = async (
  timeoutMs: number,
): Promise<boolean> => {
  for (;;) {
    // Asked again each time: a stop or a newer play drops it without a word.
    const start = [...reading].find(({ isWanted }) => isWanted());
    if (!start) return true;
    if (performance.now() - start.pressedAt >= timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, LOCAL_START_POLL_MS));
  }
};
