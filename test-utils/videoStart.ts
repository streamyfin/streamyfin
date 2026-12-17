import { enterVideoSession, videoStartHeld } from "@/utils/videoSession";

/**
 * A video entering now, and whether its start report may go yet. `leave()`
 * also clears the wait's cap: a test that fails before the wait settles would
 * otherwise leave that real timer running, and the Jest worker with it.
 */
export const watchVideoStart = (capMs = 60_000) => {
  const leaveSession = enterVideoSession();
  // The cap is a setTimeout set within the call, and only when something holds the start.
  const setTimeoutSpy = jest.spyOn(globalThis, "setTimeout");
  let went = false;
  let caps: unknown[] = [];
  try {
    void videoStartHeld(capMs).then(() => {
      went = true;
    });
    // Read before the restore, which empties the spy's record.
    caps = setTimeoutSpy.mock.results.map((result) => result.value);
  } finally {
    setTimeoutSpy.mockRestore();
  }
  return {
    get went() {
      return went;
    },
    leave: () => {
      for (const cap of caps)
        clearTimeout(cap as ReturnType<typeof setTimeout>);
      leaveSession();
    },
  };
};
