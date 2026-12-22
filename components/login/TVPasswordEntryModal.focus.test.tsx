import { act, render, screen } from "@testing-library/react-native";
import type { TestInstance } from "test-renderer";
import { TVPasswordEntryModal } from "./TVPasswordEntryModal";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
}));
// The index pulls in every TV component and its native modules; the sheet only
// needs the focus animation, which needs no provider here.
jest.mock("@/components/tv", () => ({
  useTVFocusAnimation: () => ({
    focused: false,
    handleFocus: jest.fn(),
    handleBlur: jest.fn(),
    animatedStyle: {},
  }),
}));
jest.mock("@/hooks/useTVBackPress", () => ({
  useTVBackPress: () => {},
}));

// The sheet drew its input and submit button only after the 100 ms isReady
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

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["performance"] });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test("renders the password input and submit button before the focus timer fires", async () => {
  await render(
    <TVPasswordEntryModal
      visible
      onClose={() => {}}
      onSubmit={async () => {}}
      username='someone'
    />,
  );

  expect(
    screen.getByPlaceholderText("login.password_placeholder"),
  ).toBeTruthy();
  expect(screen.getByText("login.login_button")).toBeTruthy();
  expect(preferredFocusOf(screen.getByText("login.login_button"))).toBe(
    undefined,
  );
  expect(
    preferredFocusOf(screen.getByPlaceholderText("login.password_placeholder")),
  ).toBe(false);

  await advance(100);

  expect(
    preferredFocusOf(screen.getByPlaceholderText("login.password_placeholder")),
  ).toBe(true);
});
