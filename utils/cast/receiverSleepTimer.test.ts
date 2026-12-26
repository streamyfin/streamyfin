import {
  parseReceiverSleepTimer,
  receiverSleepAtPosition,
  receiverSleepDuration,
} from "./receiverSleepTimer";

describe("the sleep timer the receiver keeps", () => {
  const timer = (data: unknown) => ({ type: "sleepTimer", data });

  it.each([
    ["another message", { type: "queue", data: { version: 1 } }],
    ["a timer without data", { type: "sleepTimer" }],
    [
      "a mode this app does not know",
      timer({ mode: "chapter", remainingSeconds: null, expired: false }),
    ],
    [
      "a duration with no time left given",
      timer({ mode: "duration", remainingSeconds: null, expired: false }),
    ],
    [
      "a time left below zero",
      timer({ mode: "duration", remainingSeconds: -1, expired: false }),
    ],
    [
      "an end that is not a boolean",
      timer({ mode: "off", remainingSeconds: null, expired: "no" }),
    ],
    ["a raw payload", "sleepTimer"],
  ])("does not read %s", (_name, message) => {
    expect(parseReceiverSleepTimer(message)).toBeNull();
  });

  it("reads no time left for a mode other than a duration", () => {
    expect(
      parseReceiverSleepTimer(
        timer({ mode: "endOfItem", remainingSeconds: 12, expired: false }),
      ),
    ).toEqual({ mode: "endOfItem", remainingSeconds: null, expired: false });
  });

  // The receiver refuses a duration of no time: a timer under half a second
  // still goes out, as one second.
  it.each([
    [600_000, 600],
    [90_400, 90],
    [200, 1],
  ])("a duration of %i ms goes out as %i seconds", (ms, seconds) => {
    expect(receiverSleepDuration(ms)).toEqual({ mode: "duration", seconds });
  });

  it("a position before the start goes out as the start", () => {
    expect(receiverSleepAtPosition(-3)).toEqual({
      mode: "position",
      positionSeconds: 0,
    });
  });
});
