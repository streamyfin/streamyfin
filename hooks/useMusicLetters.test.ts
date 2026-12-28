import { act, renderHook } from "@testing-library/react-native";
import { useLetterJump } from "./useLetterJump";
import { useMusicLetters } from "./useMusicLetters";

const mockToastError = jest.fn();
jest.mock("sonner-native", () => ({
  toast: { error: (message: string) => mockToastError(message) },
}));
let mockLanguage = "en";
jest.mock("react-i18next", () => ({
  useTranslation: () => {
    const { useCallback } = jest.requireActual("react");
    const language = mockLanguage;
    return {
      t: useCallback((key: string) => `${language} ${key}`, [language]),
    };
  },
}));

const loaded = {
  data: { pages: [], pageParams: [] },
  isError: false,
  isFetching: false,
  isPaused: false,
  isPlaceholderData: false,
};
const failed = { ...loaded, data: undefined, isError: true };

beforeEach(() => {
  mockToastError.mockClear();
  mockLanguage = "en";
});

test("a failed jump is reported once, not again in another language", async () => {
  const { result, rerender } = await renderHook(
    ({ failing }: { failing: string | null }) => {
      const jump = useLetterJump();
      const query = jump.letter === failing ? failed : loaded;
      return useMusicLetters(jump, true, query);
    },
    { initialProps: { failing: "S" as string | null } },
  );
  await act(async () => result.current?.onSelect("S"));
  expect(result.current?.active).toBeNull();
  await act(async () => result.current?.onSelect("T"));
  expect(result.current?.active).toBe("T");

  mockLanguage = "sv";
  await rerender({ failing: "S" });
  expect(mockToastError.mock.calls).toEqual([["en library.jump_failed"]]);

  await act(async () => result.current?.onSelect("S"));
  expect(mockToastError.mock.calls).toEqual([
    ["en library.jump_failed"],
    ["sv library.jump_failed"],
  ]);
  expect(result.current?.active).toBe("T");
});

// Offline between two tries, a query waits for the connection without an error.
test("a jump that pauses goes back too", async () => {
  const { result } = await renderHook(() => {
    const jump = useLetterJump();
    return useMusicLetters(
      jump,
      true,
      jump.letter === "S"
        ? { ...loaded, isPaused: true, isPlaceholderData: true }
        : loaded,
    );
  });
  await act(async () => result.current?.onSelect("S"));
  expect(result.current).toMatchObject({ active: null, resultKey: "0" });
  expect(mockToastError).toHaveBeenCalledTimes(1);
});

test("a list that has not loaded has no letters", async () => {
  const { result } = await renderHook(() =>
    useMusicLetters(useLetterJump(), true, failed),
  );
  expect(result.current).toBeUndefined();
  expect(mockToastError).not.toHaveBeenCalled();
});
