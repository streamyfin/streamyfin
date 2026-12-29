/**
 * A sheet's one action at a time, and no answer once the sheet is gone.
 * Android TV can deliver one press twice in the same batch, before a
 * disabled state reaches the button, and an answer that came after the user
 * closed the sheet closed the screen under it instead.
 */
export const createSubmission = () => {
  // Bumped on every show(): a submission started before the sheet's current
  // presentation belongs to an earlier one, even if the sheet was dismissed
  // and reopened (and so no longer "dismissed") by the time it settles.
  let generation = 0;
  let running = false;
  let dismissed = false;
  let startedAtGeneration = -1;
  return {
    /**
     * Marks the sheet shown, from its mount effect: React runs that effect's
     * cleanup and setup again without unmounting, under Fast Refresh and
     * StrictMode.
     */
    show: (): void => {
      generation += 1;
      dismissed = false;
    },
    /** Starts the action, unless one is running or the sheet is gone. */
    start: (): boolean => {
      if (running || dismissed) return false;
      running = true;
      startedAtGeneration = generation;
      return true;
    },
    /**
     * Ends it; whether the sheet is still showing the same presentation that
     * started it, so its outcome may be applied.
     */
    finish: (): boolean => {
      running = false;
      return !dismissed && startedAtGeneration === generation;
    },
    /** Marks the sheet gone; true the first time only. */
    dismiss: (): boolean => {
      if (dismissed) return false;
      dismissed = true;
      return true;
    },
  };
};
