import { renderHook } from "@testing-library/react-native";
import { Alert } from "react-native";
import { useStartPosition } from "@/hooks/useStartPosition";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { settingsAtom } from "@/utils/atoms/settings";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

const TICKS = 90 * 10_000_000;

const resolveStart = async (
  positionTicks: number | null | undefined,
  showResumeDialog: boolean,
) => {
  const { Wrapper } = createPerfWrapper((store) =>
    store.set(settingsAtom, { showResumeDialog }),
  );
  const { result } = await renderHook(() => useStartPosition(), {
    wrapper: Wrapper,
  });
  const start = jest.fn();
  result.current(positionTicks, start);
  return start;
};

beforeEach(() => {
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test.each([undefined, null, 0])(
  "starts at 0 without asking when there is no progress (%s)",
  async (ticks) => {
    const start = await resolveStart(ticks, true);
    expect(start).toHaveBeenCalledWith(0);
    expect(Alert.alert).not.toHaveBeenCalled();
  },
);

test("resumes at once when the question is turned off", async () => {
  const start = await resolveStart(TICKS, false);
  expect(start).toHaveBeenCalledWith(TICKS);
  expect(Alert.alert).not.toHaveBeenCalled();
});

test("asks resume or restart, and cancel starts nothing", async () => {
  const start = await resolveStart(TICKS, true);
  expect(start).not.toHaveBeenCalled();
  const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls[0];
  expect([title, message]).toEqual([
    "item_card.resume_playback",
    "item_card.resume_playback_description",
  ]);
  expect(buttons?.map((button) => button.text)).toEqual([
    "common.cancel",
    "item_card.play_from_start",
    "item_card.continue_from",
  ]);
  expect(buttons?.[0].onPress).toBeUndefined();
  buttons?.[1].onPress?.();
  buttons?.[2].onPress?.();
  expect(start.mock.calls).toEqual([[0], [TICKS]]);
});
