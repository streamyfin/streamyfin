import { renderHook } from "@testing-library/react-native";
import { createRef } from "react";
import { Alert } from "react-native";
import type { TVRemoteKeyEvent } from "@/hooks/useTVEventHandler";
import { pressTVBack } from "@/test-utils/tvBackPress";
import {
  isStillWatchingDueAtEnd,
  resetStillWatchingSession,
} from "@/utils/stillWatching";
import { useRemoteControl } from "./useRemoteControl";

let mockConfirmBeforeStopping = true;

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/i18n", () => ({
  __esModule: true,
  default: { t: (key: string) => key },
}));
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: { confirmBeforeStoppingPlayback: mockConfirmBeforeStopping },
  }),
}));
let mockRemote: (event: TVRemoteKeyEvent) => void = () => undefined;
jest.mock("@/hooks/useTVEventHandler", () => ({
  useTVEventHandler: (handler: typeof mockRemote) => {
    mockRemote = handler;
  },
}));

const pressBack = async (props: { showControls?: boolean } = {}) => {
  const onBack = jest.fn();
  const onWillExit = jest.fn();
  const onHideControls = jest.fn();
  await renderHook(() =>
    useRemoteControl({
      showControls: props.showControls ?? false,
      toggleControls: jest.fn(),
      onBack,
      onWillExit,
      onHideControls,
      videoTitle: "Movie",
    }),
  );
  const handled = pressTVBack();
  return { handled, onBack, onWillExit, onHideControls };
};

afterEach(() => jest.restoreAllMocks());

beforeEach(() => {
  mockConfirmBeforeStopping = true;
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});

describe("pressing back with the controls hidden", () => {
  test("asks before stopping playback by default", async () => {
    const { handled, onBack } = await pressBack();

    expect(handled).toBe(true);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  test("stops playback straight away when the confirmation is turned off", async () => {
    mockConfirmBeforeStopping = false;

    const { handled, onBack, onWillExit } = await pressBack();

    expect(handled).toBe(true);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(onBack).toHaveBeenCalledTimes(1);
    // The countdown must still be held back while the player closes.
    expect(onWillExit).toHaveBeenCalledTimes(1);
  });
});

describe("pressing back with the controls visible", () => {
  test("only hides them, whatever the setting", async () => {
    mockConfirmBeforeStopping = false;

    const { onBack, onHideControls } = await pressBack({ showControls: true });

    expect(onHideControls).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

// UIKit closes a pushed player on Menu without telling JavaScript: with the
// controls up, the video view takes the press and hands it over through this.
describe("Menu handed over by the Apple TV's video view", () => {
  const pressMenu = async (showControls: boolean) => {
    const onBack = jest.fn();
    const onHideControls = jest.fn();
    const menuPressRef = createRef<() => void>();
    const { unmount } = await renderHook(() =>
      useRemoteControl({
        showControls,
        toggleControls: jest.fn(),
        onBack,
        onHideControls,
        menuPressRef,
      }),
    );
    menuPressRef.current?.();
    return { onBack, onHideControls, menuPressRef, unmount };
  };

  test("hides the controls", async () => {
    const { onHideControls } = await pressMenu(true);

    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  // They can time out while the press is on its way.
  test.each([true, false])(
    "never leaves the player, controls shown: %s",
    async (showControls) => {
      const { onBack } = await pressMenu(showControls);

      expect(onBack).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();
    },
  );

  test("has nobody to go to once the controls are gone", async () => {
    const { menuPressRef, unmount } = await pressMenu(true);
    expect(menuPressRef.current).not.toBeNull();

    await unmount();

    expect(menuPressRef.current).toBeNull();
  });
});

const renderRemote = async (initial: {
  showControls: boolean;
  disableSeeking: boolean;
}) => {
  const calls = {
    togglePlay: jest.fn(),
    setPlayback: jest.fn(),
    onInteraction: jest.fn(),
    onSeekLeft: jest.fn(),
    onSeekRight: jest.fn(),
    onMinimalSeekLeft: jest.fn(),
    onMinimalSeekRight: jest.fn(),
    onLongSeekLeftStart: jest.fn(),
    onLongSeekRightStart: jest.fn(),
    onLongSeekStop: jest.fn(),
    onVerticalDpad: jest.fn(),
  };
  const { rerender } = await renderHook(
    (props: typeof initial) =>
      useRemoteControl({
        ...props,
        ...calls,
        toggleControls: jest.fn(),
        isProgressBarFocused: true,
      }),
    { initialProps: initial },
  );
  return { calls, rerender };
};
const press = (eventType: string, eventKeyAction = 1) =>
  mockRemote({ eventType, eventKeyAction } as TVRemoteKeyEvent);

// Some remotes have two keys where others have one that does both.
describe("a remote with separate Play and Pause keys", () => {
  test.each([
    { key: "pause", playing: false, showControls: true, sheet: false },
    { key: "pause", playing: false, showControls: false, sheet: false },
    { key: "pause", playing: false, showControls: false, sheet: true },
    { key: "play", playing: true, showControls: true, sheet: false },
    { key: "play", playing: true, showControls: false, sheet: false },
    { key: "play", playing: true, showControls: false, sheet: true },
  ])(
    "$key asks for its own state, controls shown: $showControls, sheet open: $sheet",
    async ({ key, playing, showControls, sheet }) => {
      const { calls } = await renderRemote({
        showControls,
        disableSeeking: sheet,
      });

      press(key);

      expect(calls.setPlayback.mock.calls).toEqual([[playing]]);
      expect(calls.togglePlay).not.toHaveBeenCalled();
      expect(calls.onInteraction).toHaveBeenCalledTimes(1);
    },
  );
});

// A sheet is a route above the player, and the remote's events reach both.
describe("with a sheet open over the player", () => {
  const pressEveryArrow = () => {
    for (const arrow of ["left", "right", "up", "down"]) press(arrow);
    press("longLeft", 0);
    press("longRight", 0);
  };

  test.each([true, false])(
    "the arrows leave the video alone, controls shown: %s",
    async (showControls) => {
      const { calls } = await renderRemote({
        showControls,
        disableSeeking: true,
      });

      pressEveryArrow();

      expect(calls.onSeekLeft).not.toHaveBeenCalled();
      expect(calls.onSeekRight).not.toHaveBeenCalled();
      expect(calls.onMinimalSeekLeft).not.toHaveBeenCalled();
      expect(calls.onMinimalSeekRight).not.toHaveBeenCalled();
      expect(calls.onLongSeekLeftStart).not.toHaveBeenCalled();
      expect(calls.onLongSeekRightStart).not.toHaveBeenCalled();
      expect(calls.onVerticalDpad).not.toHaveBeenCalled();
    },
  );

  test("play/pause still works", async () => {
    const { calls } = await renderRemote({
      showControls: false,
      disableSeeking: true,
    });

    press("playPause");

    expect(calls.togglePlay).toHaveBeenCalledTimes(1);
  });

  // Browsing a long list must not let the controls time out underneath.
  test("the arrows keep visible controls from timing out", async () => {
    const { calls } = await renderRemote({
      showControls: true,
      disableSeeking: true,
    });

    press("right");

    expect(calls.onInteraction).toHaveBeenCalledTimes(1);
  });

  test("a hold that began before the sheet opened stops", async () => {
    const { calls, rerender } = await renderRemote({
      showControls: false,
      disableSeeking: false,
    });
    press("longRight", 0);
    expect(calls.onLongSeekRightStart).toHaveBeenCalledTimes(1);
    expect(calls.onLongSeekStop).not.toHaveBeenCalled();

    await rerender({ showControls: false, disableSeeking: true });

    expect(calls.onLongSeekStop).toHaveBeenCalledTimes(1);
  });

  test("the arrows seek again once it closes", async () => {
    const { calls, rerender } = await renderRemote({
      showControls: false,
      disableSeeking: true,
    });
    await rerender({ showControls: false, disableSeeking: false });
    calls.onLongSeekStop.mockClear();

    press("left");
    press("longRight", 0);
    press("longRight", 1);

    expect(calls.onMinimalSeekLeft).toHaveBeenCalledTimes(1);
    expect(calls.onLongSeekRightStart).toHaveBeenCalledTimes(1);
    expect(calls.onLongSeekStop).toHaveBeenCalledTimes(1);
  });
});

// Android keeps one long press state for every arrow. Releasing a second arrow
// resets it, so the held one is then released as a short press.
describe("tapping a second arrow while one is held", () => {
  const holds = [
    { held: "left", long: "longLeft", start: "onLongSeekLeftStart" },
    { held: "right", long: "longRight", start: "onLongSeekRightStart" },
  ] as const;
  const cases = holds.flatMap((hold) =>
    [true, false].map((showControls) => ({ ...hold, showControls })),
  );

  test.each(cases)(
    "releasing $held stops the seek without another jump, controls shown: $showControls",
    async ({ held, long, start, showControls }) => {
      const { calls } = await renderRemote({
        showControls,
        disableSeeking: false,
      });
      calls.onLongSeekStop.mockClear();

      press(long, 0);
      press("longUp");
      press(held);

      expect(calls[start]).toHaveBeenCalledTimes(1);
      expect(calls.onLongSeekStop).toHaveBeenCalledTimes(1);
      expect(calls.onMinimalSeekLeft).not.toHaveBeenCalled();
      expect(calls.onMinimalSeekRight).not.toHaveBeenCalled();
      expect(calls.onSeekLeft).not.toHaveBeenCalled();
      expect(calls.onSeekRight).not.toHaveBeenCalled();
    },
  );

  test("the next short press seeks again", async () => {
    const { calls } = await renderRemote({
      showControls: false,
      disableSeeking: false,
    });
    press("longLeft", 0);
    press("longUp");
    press("left");

    press("left");

    expect(calls.onMinimalSeekLeft).toHaveBeenCalledTimes(1);
  });

  test("a hold a sheet cut short does not swallow the first press after it", async () => {
    const { calls, rerender } = await renderRemote({
      showControls: false,
      disableSeeking: false,
    });
    press("longLeft", 0);
    await rerender({ showControls: false, disableSeeking: true });
    press("longLeft", 1);
    await rerender({ showControls: false, disableSeeking: false });

    press("left");

    expect(calls.onMinimalSeekLeft).toHaveBeenCalledTimes(1);
  });
});

// "Are you still watching?" also comes to a viewer who left the remote alone
// for as long as the session has to run.
describe("a viewer the idle rule would ask", () => {
  const isIdle = () =>
    isStillWatchingDueAtEnd({
      preset: "short",
      remainingMs: 0,
      tracksInput: true,
    });

  beforeEach(async () => {
    resetStillWatchingSession(Date.now() - 61 * 60_000);
    await renderRemote({ showControls: false, disableSeeking: false });
  });
  afterEach(() => resetStillWatchingSession());

  test.each(["right", "select", "playPause", "menu"])(
    "is there once %s is pressed",
    (key) => {
      expect(isIdle()).toBe(true);
      press(key);
      expect(isIdle()).toBe(false);
    },
  );

  // Android TV sends Back to the back handler alone.
  test("is there once back is pressed", () => {
    pressTVBack();
    expect(isIdle()).toBe(false);
  });

  test("is there once the video view hands Menu over", async () => {
    const menuPressRef = createRef<() => void>();
    await renderHook(() =>
      useRemoteControl({
        showControls: true,
        toggleControls: jest.fn(),
        menuPressRef,
      }),
    );
    menuPressRef.current?.();
    expect(isIdle()).toBe(false);
  });

  // A card taking the focus sends these too, with nobody in the room.
  test.each(["focus", "blur"])("is still idle on a %s event", (event) => {
    press(event);
    expect(isIdle()).toBe(true);
  });
});
