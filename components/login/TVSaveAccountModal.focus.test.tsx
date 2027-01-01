import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { BackHandler, Keyboard } from "react-native";
import type { TestInstance } from "test-renderer";
import { TVSaveAccountModal } from "./TVSaveAccountModal";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
  useTVTextGrowth: () => 1,
}));
// The hook only drives the focus scale; its import drags in the provider graph.
jest.mock("@/components/tv/hooks/useTVFocusAnimation", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));
// The index pulls in every TV component and its native modules; the sheet only
// needs the real card, which is rendered rather than replaced.
jest.mock("@/components/tv", () => ({
  TVOptionCard: jest.requireActual("@/components/tv/TVOptionCard").TVOptionCard,
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));

// The sheet drew its security cards only after the 100 ms isReady timer; the
// first frame has to show them, with only the preferred focus still waiting.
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

const renderSheet = () =>
  render(
    <TVSaveAccountModal
      visible
      onClose={() => {}}
      onSave={() => {}}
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

test("renders the security cards before the focus timer fires", async () => {
  await renderSheet();

  expect(screen.getByText("save_account.no_protection")).toBeTruthy();
  expect(screen.getByText("save_account.pin_code")).toBeTruthy();
  expect(screen.getByText("save_account.password")).toBeTruthy();
  expect(preferredFocusOf(screen.getByText("save_account.no_protection"))).toBe(
    false,
  );

  await advance(100);

  expect(preferredFocusOf(screen.getByText("save_account.no_protection"))).toBe(
    true,
  );
});

test("dismisses the software keyboard when the remote-driven sheet opens", async () => {
  const dismiss = jest.spyOn(Keyboard, "dismiss").mockImplementation(() => {});

  await renderSheet();

  expect(dismiss).toHaveBeenCalled();
});

// tvOS ignores a focus request for a view that leaves `disabled` in the same
// commit, so Save is always focusable and the complete PIN alone flips its
// preferred focus.
test("moves preferred focus to Save when the fourth PIN digit lands", async () => {
  await renderSheet();
  await advance(100);

  await fireEvent.press(screen.getByText("save_account.pin_code"));

  for (let i = 0; i < 3; i++) {
    await fireEvent.press(screen.getByRole("button", { name: "1" }));
  }
  expect(preferredFocusOf(screen.getByText("save_account.save_button"))).toBe(
    false,
  );

  await fireEvent.press(screen.getByRole("button", { name: "1" }));
  expect(preferredFocusOf(screen.getByText("save_account.save_button"))).toBe(
    true,
  );
});

// The Pressables no longer carry `disabled` (the tvOS focus engine ignores a
// view that leaves it in the same commit as a focus request), so the state
// reaches assistive technology as pure metadata instead.
test("names Back and Save as buttons and keeps Save's disabled state exposed", async () => {
  await renderSheet();
  await advance(100);
  await fireEvent.press(screen.getByText("save_account.pin_code"));

  expect(screen.getByRole("button", { name: "common.back" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "save_account.save_button" }).props
      .accessibilityState.disabled,
  ).toBe(true);

  for (let i = 0; i < 4; i++) {
    await fireEvent.press(screen.getByRole("button", { name: "1" }));
  }

  expect(
    screen.getByRole("button", { name: "save_account.save_button" }).props
      .accessibilityState.disabled,
  ).toBe(false);
});

const backHandler = () => {
  const calls = jest.mocked(BackHandler.addEventListener).mock.calls;
  return calls.find(([event]) => event === "hardwareBackPress")?.[1] as
    | (() => boolean)
    | undefined;
};

test("back press on the security step closes the sheet", async () => {
  const onClose = jest.fn();
  jest.spyOn(BackHandler, "addEventListener");
  render(
    <TVSaveAccountModal
      visible
      onClose={onClose}
      onSave={() => {}}
      username='someone'
    />,
  );
  await advance(100);

  expect(backHandler()?.()).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
});
