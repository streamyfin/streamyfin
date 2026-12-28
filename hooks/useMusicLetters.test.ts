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
  isPlaceholderData: false,
};
const failed = { ...loaded, data: undefined, isError: true };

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
  expect(mockToastError).toHaveBeenLastCalledWith("sv library.jump_failed");
  expect(result.current?.active).toBe("T");
});
