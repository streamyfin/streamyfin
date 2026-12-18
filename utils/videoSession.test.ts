import { act, renderHook } from "@testing-library/react-native";
import { AppState } from "react-native";
import {
  VIDEO_START_PAUSE_REPORT_WAIT_MS as CAP_MS,
  PLAYBACK_REPORT_TIMEOUT_MS,
} from "@/constants/Playback";
import {
  claimAudioOwner,
  notePendingAudioPlay,
  releaseAudioOwner,
  resumeAudioOwner,
} from "@/services/audioOwner";
import {
  appStateRemovalCount,
  emitAppState,
  stubReactNative,
} from "@/test-utils/reactNative";
import {
  createPauseReportHold,
  enterVideoSession,
  holdVideoStart,
  isVideoSessionOpen,
  onVideoSessionEnter,
  reserveVideoSession,
  useIsVideoSessionOpen,
  videoStartHeld,
} from "./videoSession";

describe("the video session", () => {
  test("is open from the moment a player enters until it leaves", () => {
    expect(isVideoSessionOpen()).toBe(false);
    const leave = enterVideoSession();
    expect(isVideoSessionOpen()).toBe(true);
    leave();
    expect(isVideoSessionOpen()).toBe(false);
  });

  // The page player and the native one overlap while one hands over to the
  // other: the first to leave must not close it under the second.
  test("stays open until the last player has left", () => {
    const leavePage = enterVideoSession();
    const leaveNative = enterVideoSession();

    leavePage();
    expect(isVideoSessionOpen()).toBe(true);
    // An effect cleanup that runs twice counts once.
    leavePage();
    expect(isVideoSessionOpen()).toBe(true);

    leaveNative();
    expect(isVideoSessionOpen()).toBe(false);
  });

  // The mini player steps aside for a film: it renders from this.
  test("tells what renders from it as players enter and leave", async () => {
    const { result } = await renderHook(() => useIsVideoSessionOpen());
    expect(result.current).toBe(false);

    let leavePage = () => {};
    await act(async () => {
      leavePage = enterVideoSession();
    });
    expect(result.current).toBe(true);

    let leaveNative = () => {};
    await act(async () => {
      leaveNative = enterVideoSession();
      leavePage();
    });
    expect(result.current).toBe(true);

    await act(async () => {
      leaveNative();
    });
    expect(result.current).toBe(false);
  });

  // Music or a book pauses as a film starts: each player that enters is heard,
  // the second of an overlap too, and nothing once the listener stopped.
  test("tells each player that enters to who listens", () => {
    const heard: boolean[] = [];
    const stop = onVideoSessionEnter(() => heard.push(isVideoSessionOpen()));

    const leavePage = enterVideoSession();
    const leaveNative = enterVideoSession();
    leavePage();
    leaveNative();
    stop();
    enterVideoSession()();

    expect(heard).toEqual([true, true]);
  });
});

// The server knows one session for the whole app: the film's start report
// must reach it after the pause of the music or the book that played, or it
// lists the music again over the film (Native player, 16/12).
describe("a video's start", () => {
  /** Whether `promise` has settled, once the microtasks queued now have run. */
  const settled = async (promise: Promise<unknown>) => {
    let done = false;
    void promise.then(() => {
      done = true;
    });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return done;
  };

  const deferred = () => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test("goes at once when nothing played", async () => {
    expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
  });

  test("waits for the pause report of what played", async () => {
    const pause = deferred();
    holdVideoStart(pause.promise);

    const start = videoStartHeld(CAP_MS);
    expect(await settled(start)).toBe(false);

    pause.resolve();
    expect(await settled(start)).toBe(true);
  });

  test("goes at the cap when the pause report never comes", async () => {
    holdVideoStart(new Promise(() => {}));

    const start = videoStartHeld(CAP_MS);
    jest.advanceTimersByTime(CAP_MS - 1);
    expect(await settled(start)).toBe(false);

    jest.advanceTimersByTime(1);
    expect(await settled(start)).toBe(true);
  });

  describe("backgrounding during the pause wait", () => {
    const originalState = AppState.currentState;
    afterEach(() => {
      Object.defineProperty(AppState, "currentState", { value: originalState });
      stubReactNative();
    });

    test("keeps the deadline in iOS PiP", async () => {
      stubReactNative({ OS: "ios" });
      holdVideoStart(new Promise(() => {}));
      const start = videoStartHeld(CAP_MS);
      emitAppState("background");
      expect(await settled(start)).toBe(false);
      jest.advanceTimersByTime(CAP_MS);
      expect(await settled(start)).toBe(true);
    });

    test("releases a pending start in Android PiP without a timer tick", async () => {
      stubReactNative({ OS: "android" });
      Object.defineProperty(AppState, "currentState", { value: "active" });
      holdVideoStart(new Promise(() => {}));
      const start = videoStartHeld(CAP_MS);
      expect(await settled(start)).toBe(false);

      emitAppState("background");
      expect(await settled(start)).toBe(true);
      expect(appStateRemovalCount()).toBe(1);
      expect(jest.getTimerCount()).toBe(0);
    });

    test("consumes the wait immediately when already in the background", async () => {
      stubReactNative({ OS: "android" });
      Object.defineProperty(AppState, "currentState", { value: "background" });
      holdVideoStart(new Promise(() => {}));
      expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
      Object.defineProperty(AppState, "currentState", { value: "active" });
      expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
    });
  });

  test("goes once a pause report that failed is over", async () => {
    const pause = deferred();
    holdVideoStart(pause.promise);

    const start = videoStartHeld(CAP_MS);
    pause.reject(new Error("offline"));

    expect(await settled(start)).toBe(true);
  });

  // A hold is for the start of the video that entered: one that never
  // settles must not hold every film after it.
  test("waits only for what played as it entered", async () => {
    holdVideoStart(new Promise(() => {}));
    void videoStartHeld(CAP_MS);

    expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
  });

  // What played as a video entered that never started holds nothing once
  // that video left: the next one would wait for a pause long gone.
  test("waits for nothing a video that left held", async () => {
    const leave = enterVideoSession();
    holdVideoStart(new Promise(() => {}));
    leave();

    expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
  });

  describe("held by a player of music or a book", () => {
    const originalState = AppState.currentState;
    afterEach(() => {
      Object.defineProperty(AppState, "currentState", { value: originalState });
      stubReactNative();
    });

    test.each(["before entry", "after entry", "after expiry"])(
      "a pause sent %s holds overlapping starts only to their own deadlines",
      async (sent) => {
        const pause = createPauseReportHold();
        let answer = sent === "before entry" ? pause.reportSent() : undefined;
        const enter = () => {
          const leave = enterVideoSession();
          if (!answer) pause.hold();
          return { leave, start: videoStartHeld(CAP_MS) };
        };
        const first = enter();
        if (sent === "after entry") answer = pause.reportSent();
        jest.advanceTimersByTime(CAP_MS / 2);
        const second = enter();
        try {
          expect(await settled(first.start)).toBe(false);
          jest.advanceTimersByTime(CAP_MS / 2);
          expect(await settled(first.start)).toBe(true);
          first.leave();
          answer ??= pause.reportSent();
          expect(await settled(second.start)).toBe(false);
          const later = enter();
          later.leave();
          expect(await settled(later.start)).toBe(true);
          jest.advanceTimersByTime(CAP_MS / 2);
          expect(await settled(second.start)).toBe(true);
          second.leave();
          expect(jest.getTimerCount()).toBe(0);
        } finally {
          answer?.();
          first.leave();
          second.leave();
        }
      },
    );

    test("a pause answered after the first deadline releases the overlapping player", async () => {
      const answer = createPauseReportHold().reportSent();
      jest.advanceTimersByTime(PLAYBACK_REPORT_TIMEOUT_MS - 1);
      const leaveFirst = enterVideoSession();
      const first = videoStartHeld(CAP_MS);
      jest.advanceTimersByTime(CAP_MS / 2);
      const leaveSecond = enterVideoSession();
      const second = videoStartHeld(CAP_MS);
      try {
        jest.advanceTimersByTime(CAP_MS / 2);
        expect(await settled(first)).toBe(true);
        expect(await settled(second)).toBe(false);
        answer();
        expect(await settled(second)).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        leaveFirst();
        leaveSecond();
      }
    });

    test.each(["already backgrounded", "backgrounded while waiting"])(
      "an Android start %s consumes the pause even without a timer tick",
      async (when) => {
        stubReactNative({ OS: "android" });
        Object.defineProperty(AppState, "currentState", {
          value: when === "already backgrounded" ? "background" : "active",
        });
        const answer = createPauseReportHold().reportSent();
        const leave = enterVideoSession();
        try {
          const first = videoStartHeld(CAP_MS);
          if (when === "backgrounded while waiting") emitAppState("background");
          expect(await settled(first)).toBe(true);
          leave();
          Object.defineProperty(AppState, "currentState", { value: "active" });
          const close = enterVideoSession();
          const later = videoStartHeld(CAP_MS);
          close();
          expect(await settled(later)).toBe(true);
          expect(jest.getTimerCount()).toBe(0);
        } finally {
          answer();
          leave();
        }
      },
    );

    test.each([
      "no player",
      "abandoned presentation",
      "no timer tick",
      "no start",
    ])(
      "an unanswered pause with %s does not stay registered forever",
      async (presentation) => {
        const session =
          presentation === "abandoned presentation"
            ? reserveVideoSession()
            : null;
        const answer = createPauseReportHold().reportSent();
        session?.leave();
        if (presentation === "no start") enterVideoSession()();
        if (presentation === "no timer tick") {
          // Android can resume before its suspended timers catch up.
          jest.setSystemTime(Date.now() + PLAYBACK_REPORT_TIMEOUT_MS);
        } else jest.advanceTimersByTime(PLAYBACK_REPORT_TIMEOUT_MS);
        const leave = enterVideoSession();
        try {
          expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
        } finally {
          answer();
          leave();
        }
      },
    );

    test.each([
      ["resume", () => resumeAudioOwner("music")],
      ["pending Play", notePendingAudioPlay],
      ["new claim", () => claimAudioOwner("audiobook")],
      ["release", () => releaseAudioOwner("music")],
    ] as const)(
      "a %s retires the unsent pause of the previous playback",
      async (_, change) => {
        claimAudioOwner("music");
        const pause = createPauseReportHold();
        pause.hold();
        const first = videoStartHeld(CAP_MS);
        change();
        pause.hold();
        const second = videoStartHeld(CAP_MS);
        try {
          expect(await settled(first)).toBe(true);
          expect(await settled(second)).toBe(false);
          pause.reportSent()();
          expect(await settled(second)).toBe(true);
        } finally {
          releaseAudioOwner("music");
          releaseAudioOwner("audiobook");
        }
      },
    );

    test("waits for every outstanding pause of the current playback", async () => {
      claimAudioOwner("audiobook");
      const pause = createPauseReportHold();
      const first = pause.reportSent();
      const second = pause.reportSent();
      const leave = enterVideoSession();
      try {
        const start = videoStartHeld(CAP_MS);
        second();
        expect(await settled(start)).toBe(false);
        first();
        expect(await settled(start)).toBe(true);
      } finally {
        leave();
        releaseAudioOwner("audiobook");
      }
    });

    test("answering one pause leaves the others tied to their playback", async () => {
      claimAudioOwner("music");
      const pause = createPauseReportHold();
      const first = pause.reportSent();
      const second = pause.reportSent();
      first();
      resumeAudioOwner("music");
      const leave = enterVideoSession();
      try {
        expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
      } finally {
        second();
        leave();
        releaseAudioOwner("music");
      }
    });

    test("a missed pause cannot hide a headset pause after a resume", async () => {
      claimAudioOwner("music");
      const pause = createPauseReportHold();
      pause.hold();
      const start = videoStartHeld(CAP_MS);
      jest.advanceTimersByTime(CAP_MS);
      await start;
      resumeAudioOwner("music");
      const answer = pause.reportSent();
      const leave = enterVideoSession();
      try {
        expect(await settled(videoStartHeld(CAP_MS))).toBe(false);
      } finally {
        answer();
        leave();
        releaseAudioOwner("music");
      }
    });

    test("a missing pause event cannot keep renewing the same wait", async () => {
      const pause = createPauseReportHold();
      pause.hold();
      const first = videoStartHeld(CAP_MS);
      jest.advanceTimersByTime(CAP_MS);
      await first;
      pause.hold();
      try {
        expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
      } finally {
        pause.reportSent()();
      }
    });

    test("goes at once if the only outstanding pause predates a resume", async () => {
      claimAudioOwner("music");
      const earlier = createPauseReportHold().reportSent();
      resumeAudioOwner("music");
      const leave = enterVideoSession();
      try {
        expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
      } finally {
        earlier();
        leave();
        releaseAudioOwner("music");
      }
    });

    test("waits until that player's pause reached the server", async () => {
      const pause = createPauseReportHold();
      pause.hold();

      const start = videoStartHeld(CAP_MS);
      const answered = pause.reportSent();
      expect(await settled(start)).toBe(false);

      answered();
      expect(await settled(start)).toBe(true);
    });

    // A second video entering before the pause was reported waits for the
    // same report.
    test("holds a second video on the same pause", async () => {
      const pause = createPauseReportHold();
      pause.hold();
      void videoStartHeld(CAP_MS);
      pause.hold();

      const second = videoStartHeld(CAP_MS);
      expect(await settled(second)).toBe(false);

      pause.reportSent()();
      expect(await settled(second)).toBe(true);
    });

    // A pause reported before the video entered is not the one it waits
    // for: the song may have played again since (review of 2731d4d66).
    test("waits for a pause report sent after the video entered", async () => {
      const pause = createPauseReportHold();
      const earlier = pause.reportSent();
      pause.hold();
      const start = videoStartHeld(CAP_MS);

      earlier();
      expect(await settled(start)).toBe(false);

      pause.reportSent()();
      expect(await settled(start)).toBe(true);
    });

    test("holds nothing more once its pause was answered", async () => {
      const pause = createPauseReportHold();
      pause.hold();
      pause.reportSent()();
      // A report of a pause that came after it settles nothing new.
      pause.reportSent()();

      expect(await settled(videoStartHeld(CAP_MS))).toBe(true);
    });
  });
});
