import { act, renderHook } from "@testing-library/react-native";
import { Keyboard } from "react-native";
import { useKeyboardRoom } from "./useKeyboardRoom";

// The page's own frame: the only view measured here.
const mockMeasure = jest.fn();
jest.mock("@/utils/cast/measureInWindow", () => ({
  measureInWindow: () => mockMeasure(),
}));

const listeners: Record<string, (event?: unknown) => void> = {};
beforeEach(() => {
  jest.spyOn(Keyboard, "addListener").mockImplementation(((
    name: string,
    listener: (event?: unknown) => void,
  ) => {
    listeners[name] = listener;
    return { remove: () => {} };
  }) as never);
});
afterEach(() => jest.restoreAllMocks());

const frame = (y: number, bottom: number) =>
  Promise.resolve({ x: 0, y, width: 375, height: bottom - y });
// Not waited for: the listener ends once the page is measured.
const up = (height: number, screenY: number) =>
  act(async () => {
    listeners.keyboardDidShow({ endCoordinates: { height, screenY } });
  });

// Read on a device: what the keyboard covers of the page, the tabs counted once.
test.each([
  // The page runs under the tabs, which iOS keeps free by itself.
  ["an iPhone SE", { page: [0, 667], tabs: 83, keyboard: [260, 407] }, 177],
  // The page stops above the tabs, and the height leaves the system bar out.
  [
    "an Android tablet",
    { page: [88, 660], tabs: 0, keyboard: [366, 374] },
    286,
  ],
])("on %s", async (_, { page, tabs, keyboard }, room) => {
  mockMeasure.mockReturnValue(frame(page[0], page[1]));
  const { result } = await renderHook(() => useKeyboardRoom(tabs));
  expect(result.current.keyboardPadding).toBe(0);

  await up(keyboard[0], keyboard[1]);
  expect(result.current.keyboardPadding).toBe(room);
  expect(result.current.room.keyboardHeight).toBe(keyboard[0]);

  await act(async () => listeners.keyboardDidHide());
  expect(result.current.keyboardPadding).toBe(0);
});

test("a keyboard gone while the page is measured leaves no room behind", async () => {
  let measured = (_: unknown) => {};
  mockMeasure.mockReturnValue(
    new Promise((resolve) => {
      measured = resolve;
    }),
  );
  const { result } = await renderHook(() => useKeyboardRoom());

  await up(260, 407);
  await act(async () => listeners.keyboardDidHide());
  await act(async () => measured({ x: 0, y: 0, width: 375, height: 667 }));

  expect(result.current.keyboardPadding).toBe(0);
  expect(result.current.room.keyboardHeight).toBe(0);
});
