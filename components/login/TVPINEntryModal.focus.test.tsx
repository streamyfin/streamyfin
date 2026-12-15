import { act, render, screen } from "@testing-library/react-native";
import { Keyboard } from "react-native";
import type { TestInstance } from "test-renderer";
import { TVPINEntryModal } from "./TVPINEntryModal";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
}));
jest.mock("@/utils/secureCredentials", () => ({
  verifyAccountPIN: async () => false,
}));

// The sheet drew its keypad and Forgot PIN link only after the 100 ms isReady
// timer; the first frame has to show them, with only the focus still waiting.
const preferredFocusOf = (node: TestInstance | null) => {
  let current = node;
  while (current && !("hasTVPreferredFocus" in current.props)) {
    current = current.parent;
  }
  return current?.props.hasTVPreferredFocus;
};

const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

const renderSheet = (onForgotPIN?: () => void) =>
  render(
    <TVPINEntryModal
      visible
      onClose={() => {}}
      onSuccess={() => {}}
      onForgotPIN={onForgotPIN}
      serverUrl='https://server'
      userId='user'
      username='someone'
    />,
  );

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["performance"] });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("renders the keypad before the focus timer fires", async () => {
  await renderSheet();

  for (const digit of ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
    expect(screen.getByText(digit)).toBeTruthy();
  }
  expect(preferredFocusOf(screen.getByText("1"))).toBe(false);

  await advance(100);

  expect(preferredFocusOf(screen.getByText("1"))).toBe(true);
});

test("dismisses the software keyboard when the remote-driven pad opens", async () => {
  const dismiss = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {});

  await renderSheet();

  expect(dismiss).toHaveBeenCalledTimes(1);
});

test("renders the Forgot PIN link alongside the keypad when given a callback", async () => {
  await renderSheet(() => {});

  expect(screen.getByText("pin.forgot_pin")).toBeTruthy();
  expect(screen.getByText("0")).toBeTruthy();

  await advance(100);

  expect(screen.getByText("pin.forgot_pin")).toBeTruthy();
  expect(preferredFocusOf(screen.getByText("1"))).toBe(true);
});
