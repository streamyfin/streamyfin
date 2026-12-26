import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { BackHandler, Keyboard, StyleSheet } from "react-native";
import type { TestInstance } from "test-renderer";
import { TVPINEntryModal } from "./TVPINEntryModal";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
}));
jest.mock("@/utils/secureCredentials", () => ({
  verifyAccountPIN: (...args: unknown[]) => mockVerifyAccountPIN(...args),
}));

const mockVerifyAccountPIN: jest.Mock = jest.fn(async () => false);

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
  mockVerifyAccountPIN.mockReset().mockImplementation(async () => false);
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

const enterDigit = async (digit: string) => {
  await act(async () => {
    fireEvent.press(screen.getByText(digit));
  });
};

const redDotCount = () => {
  let root: TestInstance | null = screen.getByText("0");
  while (root?.parent) {
    root = root.parent;
  }
  const scan = (node: TestInstance): number =>
    (StyleSheet.flatten(node.props?.style)?.borderColor === "#ef4444" ? 1 : 0) +
    node.children.reduce(
      (sum, child) =>
        sum + (typeof child === "object" ? scan(child as TestInstance) : 0),
      0,
    );
  return root ? scan(root) : 0;
};

test("keeps every pad button focusable through a wrong PIN", async () => {
  let resolveVerify: (valid: boolean) => void = () => {};
  mockVerifyAccountPIN.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveVerify = resolve;
      }),
  );

  await renderSheet();
  await advance(100);

  for (const digit of ["1", "1", "1"]) {
    await enterDigit(digit);
  }
  await act(async () => {
    fireEvent.press(screen.getByText("1"));
  });

  // Verification is in flight. A disabled or unfocusable pad button is the
  // trap: the pressed digit holds the focus when verification starts, so
  // flipping it destroys the focus with nothing to hand it back.
  const expectFocusablePad = () => {
    for (const digit of ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
      let current: TestInstance | null = screen.getByText(digit);
      while (current && !("onPress" in current.props)) {
        current = current.parent;
      }
      expect(current?.props.disabled ?? false).toBe(false);
      expect(current?.props.focusable ?? true).toBe(true);
    }
  };
  expectFocusablePad();

  await act(async () => {
    resolveVerify(false);
  });
  await advance(300);

  expectFocusablePad();
});

test("clears the red error dots when the wrong PIN resets", async () => {
  await renderSheet();
  await advance(100);

  for (const digit of ["1", "1", "1", "1"]) {
    await enterDigit(digit);
  }

  expect(redDotCount()).toBeGreaterThan(0);

  await advance(300);

  expect(redDotCount()).toBe(0);
});

test("Back closes the sheet and discards a PIN result before the parent hides it", async () => {
  const verification = Promise.withResolvers<boolean>();
  mockVerifyAccountPIN.mockReturnValueOnce(verification.promise);
  const onClose = jest.fn();
  const onSuccess = jest.fn();
  const addListener = jest.spyOn(BackHandler, "addEventListener");
  await render(
    <TVPINEntryModal
      visible
      onClose={onClose}
      onSuccess={onSuccess}
      serverUrl='https://server'
      userId='user'
      username='someone'
    />,
  );
  await advance(100);
  for (const digit of "1234") await enterDigit(digit);
  expect(mockVerifyAccountPIN).toHaveBeenCalledTimes(1);

  const handler = addListener.mock.calls.find(
    ([event]) => event === "hardwareBackPress",
  )?.[1] as (() => boolean) | undefined;
  expect(handler).toBeTruthy();

  expect(handler?.()).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => verification.resolve(true));
  expect(onSuccess).not.toHaveBeenCalled();
});

test("reopening the sheet accepts only the new PIN verification", async () => {
  const first = Promise.withResolvers<boolean>();
  mockVerifyAccountPIN
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(true);
  const onSuccess = jest.fn();
  const sheet = (visible: boolean) => (
    <TVPINEntryModal
      visible={visible}
      onClose={() => {}}
      onSuccess={onSuccess}
      serverUrl='https://server'
      userId='user'
      username='someone'
    />
  );
  const { rerender } = await render(sheet(true));
  await advance(100);
  for (const digit of "1234") await enterDigit(digit);
  expect(mockVerifyAccountPIN).toHaveBeenCalledTimes(1);
  await rerender(sheet(false));
  await rerender(sheet(true));
  await advance(100);

  await act(async () => first.resolve(true));
  expect(onSuccess).not.toHaveBeenCalled();
  for (const digit of "4321") await enterDigit(digit);
  expect(onSuccess).toHaveBeenCalledTimes(1);
});
