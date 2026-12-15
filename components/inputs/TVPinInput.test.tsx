import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { TVPinInput } from "./TVPinInput";

const mockTypography = { body: 0, callout: 0 };
// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => mockTypography,
}));

// What useScaledTVTypography returns on a 1920x1080 Apple TV.
const SIZES = [
  ["Small", { body: 19, callout: 16 }],
  ["Large", { body: 27, callout: 22 }],
  ["Extra large", { body: 31, callout: 25 }],
] as const;

// The pad digits followed none of the TV text sizes when the PIN input was a
// mobile-style text field.
test.each(SIZES)(
  "sizes its text from the %s text size",
  async (_size, sizes) => {
    Object.assign(mockTypography, sizes);
    await render(<TVPinInput label='PIN' value='' onChangeText={() => {}} />);

    const label = StyleSheet.flatten(screen.getByText("PIN").props.style);
    const digit = StyleSheet.flatten(screen.getByText("1").props.style);
    expect(label.fontSize).toBe(sizes.callout);
    expect(digit.fontSize).toBe(sizes.body);
  },
);

test("enters digits from the remote-driven pad instead of opening a text input", async () => {
  const onChangeText = jest.fn();
  await render(<TVPinInput value='1' onChangeText={onChangeText} />);

  expect(screen.queryByPlaceholderText("Enter 4-digit PIN")).toBeNull();

  await fireEvent.press(screen.getByRole("button", { name: "2" }));

  expect(onChangeText).toHaveBeenCalledWith("12");
});

test("deletes a digit from the remote-driven pad", async () => {
  const onChangeText = jest.fn();
  await render(<TVPinInput value='12' onChangeText={onChangeText} />);

  await fireEvent.press(screen.getByRole("button", { name: "common.delete" }));

  expect(onChangeText).toHaveBeenCalledWith("1");
});

test("does not enter past the PIN length", async () => {
  const onChangeText = jest.fn();
  await render(<TVPinInput value='1234' onChangeText={onChangeText} />);

  await fireEvent.press(screen.getByRole("button", { name: "5" }));

  expect(onChangeText).not.toHaveBeenCalled();
});
