import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { TextInput } from "react-native";
import type { TestInstance } from "test-renderer";
import { stubReactNative } from "@/test-utils/reactNative";
import { markExpectedError } from "@/utils/errors";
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

// A gateway that wants a header the app cannot send refuses the password too.
test.each([
  [
    "what the sign-in says went wrong",
    markExpectedError(new Error("the header X-Gateway was not sent")),
    "the header X-Gateway was not sent",
  ],
  [
    "a wrong password for any other failure",
    new Error("Request failed with status code 401"),
    "password.invalid_password",
  ],
])("shows %s", async (_case, failure, shown) => {
  await render(
    <TVPasswordEntryModal
      visible
      onClose={() => {}}
      onSubmit={() => Promise.reject(failure)}
      username='someone'
    />,
  );
  await fireEvent.changeText(
    screen.getByPlaceholderText("login.password_placeholder"),
    "secret",
  );
  await fireEvent.press(screen.getByText("login.login_button"));

  expect(screen.getByText(shown)).toBeTruthy();
});

// tvOS puts a full-screen keyboard over the sheet, and gives the focus back to
// the field once Menu or Done closes it. Opening it again right there leaves no
// way out: Menu closed one keyboard after another.
describe("the keyboard", () => {
  const focusInput = jest.spyOn(TextInput.prototype, "focus");

  const openSheet = async (OS: "ios" | "android") => {
    stubReactNative({ OS, isTV: true });
    focusInput.mockClear();
    await render(
      <TVPasswordEntryModal
        visible
        onClose={() => {}}
        onSubmit={async () => {}}
        username='someone'
      />,
    );
    return screen.getByPlaceholderText("login.password_placeholder");
  };

  test("opens by itself once on Apple TV, then on Select", async () => {
    const field = await openSheet("ios");

    await fireEvent(field, "focus");
    expect(focusInput).toHaveBeenCalledTimes(1);

    await fireEvent(field, "focus");
    expect(focusInput).toHaveBeenCalledTimes(1);

    await fireEvent.press(field);
    expect(focusInput).toHaveBeenCalledTimes(2);
  });

  test("follows the focus on Android TV, where Back only hides it", async () => {
    const field = await openSheet("android");

    await fireEvent(field, "focus");
    await fireEvent(field, "focus");
    expect(focusInput).toHaveBeenCalledTimes(2);
  });
});
