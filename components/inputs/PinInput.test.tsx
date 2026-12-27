import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";
import { Platform, Pressable } from "react-native";
import { PinInput } from "@/components/inputs/PinInput";
import { NO_KEYBOARD_TOOLBAR } from "@/constants/Keyboard";

describe("PinInput", () => {
  // react-native-tvos puts a toolbar with a "Default" button above every iOS
  // number pad; upstream React Native and native apps show none. Naming an
  // accessory view that does not exist keeps it away, whatever else the input
  // carries.
  test("keeps the toolbar away from the iOS number pad", async () => {
    await render(<PinInput testID='pin' value='' onChangeText={() => {}} />);
    const input = screen.getByTestId("pin");

    expect(input.props.inputAccessoryViewID).toMatch(
      new RegExp(`^${NO_KEYBOARD_TOOLBAR}`),
    );
  });

  // Fabric reuses a text input's native view and diffs the new props against
  // the ones that view had. Its reuse clears the id, so the same id again is
  // never set back and the toolbar returns from the second opening on.
  test("names another accessory view each time it mounts", async () => {
    const pin = <PinInput testID='pin' value='' onChangeText={() => {}} />;
    const { unmount } = await render(pin);
    const first = screen.getByTestId("pin").props.inputAccessoryViewID;
    await unmount();
    await render(pin);

    expect(screen.getByTestId("pin").props.inputAccessoryViewID).not.toBe(
      first,
    );
  });

  // A tap on the sheet around the field closes the keyboard, so a tap on the
  // cells, which opens it, must stop there.
  test("keeps a tap on the cells from reaching what is around them", async () => {
    const around = jest.fn();
    await render(
      <Pressable onPress={around}>
        <PinInput value='12' onChangeText={() => {}} />
      </Pressable>,
    );

    await fireEvent.press(screen.getByText("1"));
    expect(around).not.toHaveBeenCalled();
  });

  test("tells screen readers how many digits a secret has, not which", async () => {
    await render(<PinInput value='12' onChangeText={() => {}} secret />);

    expect(screen.getByRole("button")).toHaveAccessibleName(
      "pin.digits_entered",
    );
  });

  test("marks a secret's field as a password, and a code's not", async () => {
    const pin = <PinInput testID='pin' value='12' onChangeText={() => {}} />;
    const { rerender } = await render(pin);
    expect(screen.getByTestId("pin").props.secureTextEntry).toBe(false);

    await rerender(
      <PinInput testID='pin' value='12' onChangeText={() => {}} secret />,
    );
    expect(screen.getByTestId("pin").props.secureTextEntry).toBe(true);
  });

  // iOS empties a password field on the first key after it is focused again,
  // and reports that before the key.
  describe("focused again with digits in, on iOS", () => {
    const Pin = ({ digits }: { digits: string }) => {
      const [value, setValue] = useState(digits);
      return (
        <PinInput
          testID='pin'
          value={value}
          onChangeText={setValue}
          length={4}
          secret
        />
      );
    };
    const focusAgain = async (digits: string) => {
      await render(<Pin digits={digits} />);
      await fireEvent(screen.getByTestId("pin"), "focus");
    };
    const press = (digit: string) =>
      act(async () => {
        const { onChangeText } = screen.getByTestId("pin").props;
        onChangeText("");
        onChangeText(digit);
      });
    const typed = () => screen.getByTestId("pin").props.value;

    test("goes on after them", async () => {
      await focusAgain("12");
      await press("3");
      expect(typed()).toBe("123");
      await fireEvent.changeText(screen.getByTestId("pin"), "1234");
      expect(typed()).toBe("1234");
    });

    test("deletes only the last", async () => {
      await focusAgain("12");
      await fireEvent.changeText(screen.getByTestId("pin"), "");
      expect(typed()).toBe("1");
      await fireEvent.changeText(screen.getByTestId("pin"), "");
      expect(typed()).toBe("");
    });

    test("takes no more digits than fit", async () => {
      await focusAgain("1234");
      await press("5");
      expect(typed()).toBe("1234");
    });
  });

  // Android empties nothing by itself: an empty field is what the user made it.
  test("takes an emptied field as it is on Android", async () => {
    const os = jest.replaceProperty(Platform, "OS", "android");
    const onChangeText = jest.fn();
    await render(
      <PinInput testID='pin' value='12' onChangeText={onChangeText} secret />,
    );
    await fireEvent(screen.getByTestId("pin"), "focus");
    await fireEvent.changeText(screen.getByTestId("pin"), "");
    os.restore();

    expect(onChangeText).toHaveBeenLastCalledWith("");
  });

  test("keeps password managers out of a secret", async () => {
    await render(
      <PinInput testID='pin' value='' onChangeText={() => {}} secret />,
    );

    expect(screen.getByTestId("pin").props).toMatchObject({
      autoComplete: "off",
      importantForAutofill: "no",
      textContentType: "none",
    });
  });
});
