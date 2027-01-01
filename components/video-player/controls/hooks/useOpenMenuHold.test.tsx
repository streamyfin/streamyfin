// The Classic player's menu on an iPhone or an iPad: the system draws it, and
// only answers when asked whether it is open.
import { act, renderHook } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { useControlsTimeout } from "../useControlsTimeout";

let mockNative: { hasOpenMenu?: () => Promise<boolean> } | null;
jest.mock("expo", () => ({
  ...jest.requireActual("expo"),
  requireOptionalNativeModule: (name: string) =>
    name === "MpvPlayer" ? mockNative : null,
}));

const TIMEOUT = 4000;
// The menu is seen closed at the next look, and the delay starts from there.
const LOOK = 250;
const onHideControls = jest.fn();
const hasOpenMenu = jest.fn<Promise<boolean>, []>();

const player = (props: { showControls?: boolean; disabled?: boolean } = {}) =>
  renderHook(
    (next: { showControls?: boolean; disabled?: boolean }) =>
      useControlsTimeout({
        showControls: true,
        isSliding: false,
        episodeView: false,
        onHideControls,
        timeout: TIMEOUT,
        ...next,
      }),
    { initialProps: props },
  );

const pass = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  jest.useFakeTimers();
  stubReactNative({ OS: "ios", isTV: false });
  hasOpenMenu.mockReset().mockResolvedValue(false);
  onHideControls.mockClear();
  mockNative = { hasOpenMenu };
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("the controls over an iOS menu", () => {
  test("leave on time when no menu is open", async () => {
    await player();
    await pass(TIMEOUT - 1);
    expect(onHideControls).not.toHaveBeenCalled();
    await pass(1);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  test("stay while the menu is open, then get the whole delay again", async () => {
    await player();
    await pass(TIMEOUT / 2);
    hasOpenMenu.mockResolvedValue(true);
    await pass(TIMEOUT * 5);
    expect(onHideControls).not.toHaveBeenCalled();

    hasOpenMenu.mockResolvedValue(false);
    await pass(TIMEOUT - 1);
    expect(onHideControls).not.toHaveBeenCalled();
    await pass(LOOK + 1);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  // An episode change or picture in picture: the answer comes back to nobody.
  test("the player leaving with a menu open stops asking and leaves no timer", async () => {
    const { unmount } = await player();
    hasOpenMenu.mockResolvedValue(true);
    await pass(TIMEOUT);

    await unmount();
    hasOpenMenu.mockClear();
    await pass(TIMEOUT * 2);

    expect(hasOpenMenu).not.toHaveBeenCalled();
    expect(onHideControls).not.toHaveBeenCalled();
  });

  test("a question that fails counts as closed", async () => {
    hasOpenMenu.mockRejectedValue(new Error("no window"));
    await player();
    await pass(TIMEOUT);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  test("leave on time in a build that cannot answer", async () => {
    mockNative = {};
    await player();
    await pass(TIMEOUT);
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });

  test("nothing is asked while the controls are hidden or the film is paused", async () => {
    const { rerender } = await player({ showControls: false });
    await pass(TIMEOUT);
    await rerender({ disabled: true });
    await pass(TIMEOUT);
    expect(hasOpenMenu).not.toHaveBeenCalled();
  });

  test.each([
    { OS: "android" as const, isTV: false },
    { OS: "ios" as const, isTV: true },
  ])("nothing is asked on $OS, TV: $isTV", async (platform) => {
    stubReactNative(platform);
    await player();
    await pass(TIMEOUT);
    expect(hasOpenMenu).not.toHaveBeenCalled();
    expect(onHideControls).toHaveBeenCalledTimes(1);
  });
});
