import { fireEvent, render, screen } from "@testing-library/react-native";
import { Keyboard, StyleSheet } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { TVInput } from "./TVInput";

jest.mock("@/utils/requestTVFocus", () => ({ requestTVFocus: jest.fn() }));

// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 31 }),
}));

// The text follows the TV text size setting. A fixed height cut the top of it
// off on Android TV at Extra large, where a TextInput pads its text inside
// that height, so the field may only set a minimum.
test("grows with the text size instead of clipping it", async () => {
  await render(<TVInput placeholder='Username' />);

  const style = StyleSheet.flatten(
    screen.getByPlaceholderText("Username").props.style,
  );
  expect(style.fontSize).toBe(31);
  expect(style.height).toBeUndefined();
  expect(style.minHeight).toBeGreaterThan(0);
});

// Android gives the focus of a field that lets go to the first one in sight:
// done with the password, the user was back on the username.
test("keeps the focus on the field when typing ends on Android TV", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const order: string[] = [];
  jest
    .mocked(requestTVFocus)
    .mockImplementationOnce((view) =>
      order.push(view ? "field focused" : "nothing focused"),
    );
  const dismiss = jest
    .spyOn(Keyboard, "dismiss")
    .mockImplementation(() => void order.push("keyboard closed"));
  await render(<TVInput placeholder='Password' />);

  const input = screen.getByPlaceholderText("Password");
  expect(input.props.submitBehavior).toBe("submit");
  await fireEvent(input, "submitEditing");

  expect(order).toEqual(["field focused", "keyboard closed"]);
  dismiss.mockRestore();
});

// The remote's focus lands on the Pressable or on the field inside it, by where it
// comes from: the end-to-end flows wait for either, so each one has a name.
test("its testID names both elements the remote can focus", async () => {
  await render(<TVInput testID='tv-field' placeholder='Username' />);

  const field = screen.getByPlaceholderText("Username");
  expect(field.props.testID).toBe("tv-field-input");
  expect(screen.getByTestId("tv-field")).toContainElement(field);
  expect(screen.getByTestId("tv-field").props.focusable).toBe(true);
});

test("names nothing without a testID", async () => {
  await render(<TVInput placeholder='Username' />);

  expect(screen.getByPlaceholderText("Username").props.testID).toBeUndefined();
});
